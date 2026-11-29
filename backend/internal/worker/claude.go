// Package worker runs reviews with the claude CLI, on jobs it gets from the api.
package worker

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/gwenneg/next-gen-review/backend/internal/review"
)

// Env returns the only environment claude gets. Building it from scratch keeps any API key
// variable (ANTHROPIC_API_KEY, ...) away from claude, so a review can't be billed to the API.
func Env() []string {
	env := []string{"DISABLE_AUTOUPDATER=1"}
	for _, name := range []string{"PATH", "HOME", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"} {
		if v := os.Getenv(name); v != "" {
			env = append(env, name+"="+v)
		}
	}
	return env
}

// Claude runs reviews with the claude CLI.
type Claude struct {
	Bin           string        // the claude executable
	Env           []string      // claude's whole environment, see Env
	Timeout       time.Duration // the longest a review may run
	ProgressEvery time.Duration // how often the token count is reported
}

// Report sends the token count to the api and returns whether to stop.
type Report func(ctx context.Context, tokens int) (stop bool, err error)

// usage is claude's token count of one message, or of the whole run in the result event.
type usage struct {
	Input         int `json:"input_tokens"`
	CacheCreation int `json:"cache_creation_input_tokens"`
	CacheRead     int `json:"cache_read_input_tokens"`
	Output        int `json:"output_tokens"`
	OutputDetails struct {
		Thinking int `json:"thinking_tokens"`
	} `json:"output_tokens_details"`
}

func (u usage) review() review.Usage {
	return review.Usage{Input: u.Input, CacheWrite: u.CacheCreation, CacheRead: u.CacheRead, Output: u.Output,
		Thinking: u.OutputDetails.Thinking}
}

// event holds the fields used from claude's stream-json output.
type event struct {
	Type         string `json:"type"`
	Subtype      string `json:"subtype"`
	APIKeySource string `json:"apiKeySource"` // in the init event: "none" means the subscription token
	Message      struct {
		ID      string `json:"id"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		// claude sends it when the message starts: the output it counts so far is a few tokens.
		Usage usage `json:"usage"`
	} `json:"message"`
	Usage *usage `json:"usage"` // in the result event: the whole run's, final
	// With --include-partial-messages, claude streams each message as it's written.
	Event struct {
		Type    string `json:"type"` // message_start, content_block_delta, message_delta, ...
		Message struct {
			ID    string `json:"id"`
			Usage usage  `json:"usage"`
		} `json:"message"` // in message_start
		Delta struct {
			Text        string `json:"text"`
			PartialJSON string `json:"partial_json"` // a tool call's input
			// Thinking comes without its text, but with claude's estimate of this delta's tokens.
			EstimatedTokens *int `json:"estimated_tokens"`
		} `json:"delta"` // in content_block_delta
		Usage *usage `json:"usage"` // in message_delta, when the message ends: claude's final count
	} `json:"event"`

	Result           string          `json:"result"`
	IsError          bool            `json:"is_error"`
	CostUSD          *float64        `json:"total_cost_usd"`    // in the result event, at API list price
	StructuredOutput json.RawMessage `json:"structured_output"` // the answer, checked against review.OutputSchema
}

var errTimeout = errors.New("the review took too long")

// bytesPerToken estimates a message's text and tool input while claude writes it. claude's reviews
// measured 2.45 to 2.77 bytes per token: 2.5 counts on the high side, so the cap stops a run early
// rather than late.
const bytesPerToken = 2.5

// message is what one message of claude has used so far.
type message struct {
	usage    review.Usage // claude's final count once the message ended
	bytes    int          // text and tool input written so far, until the message ends
	thinking int          // claude's estimate of the thinking so far, until the message ends
}

// used is the message's usage, with its output estimated until it ends.
func (m message) used() review.Usage {
	u := m.usage
	u.Output = max(u.Output, int(float64(m.bytes)/bytesPerToken)+m.thinking)
	u.Thinking = max(u.Thinking, m.thinking)
	return u
}

// maxLine is the longest line of claude's output the worker reads.
var maxLine = 64 << 20

// Flags are the claude flags of every run in a PR's checkout, which the PR author controls: the
// review, and a session continued from it. Read, Grep and Glob are the only tools. --restricted
// ignores the settings files, so the repo's .claude/settings.json can't add hooks (which would run
// commands next to the token) or env, and it keeps the file tools inside the checkout. --safe-mode
// also ignores the repo's CLAUDE.md, skills, agents and commands.
func Flags(model, effort string) []string {
	return []string{"--model", model, "--effort", effort, "--tools", "Read,Grep,Glob",
		"--permission-mode", "dontAsk", "--restricted", "--safe-mode", "--strict-mcp-config"}
}

// Run runs one review in the PR's checkout, with Flags.
func (c Claude) Run(ctx context.Context, job review.Job, report Report) review.Outcome {
	ctx, cancel := context.WithTimeoutCause(ctx, c.Timeout, errTimeout)
	defer cancel()
	args := append([]string{"-p"}, Flags(job.Model, job.Effort)...)
	args = append(args, "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--session-id", job.SessionID,
		"--json-schema", review.OutputSchema)
	cmd := exec.CommandContext(ctx, c.Bin, args...)
	cmd.Dir, cmd.Env, cmd.Stdin = job.Dir, c.Env, strings.NewReader(job.Prompt)
	stderr := &tail{max: 4096}
	cmd.Stderr = stderr
	stdout, err := cmd.StdoutPipe()
	if err == nil {
		err = cmd.Start()
	}
	if err != nil {
		return review.Outcome{Status: review.StatusFailed, Error: "start claude: " + err.Error()}
	}

	var (
		mu                   sync.Mutex             // the progress goroutine reads usage and may stop the run
		used                 = map[string]message{} // by id: claude repeats a message's usage for each content block
		current              string                 // the message being written
		text                 string                 // the latest text, kept when a run is stopped
		result               *event
		stopStatus, stopNote string
	)
	stop := func(status, note string) {
		mu.Lock()
		defer mu.Unlock()
		if stopStatus == "" {
			stopStatus, stopNote = status, note
			cancel()
		}
	}

	// Progress goes out on a timer, not on claude's output: claude prints nothing while it writes
	// a long block, such as a long thinking turn, and Cancel must still stop it.
	tick, stopTicking := context.WithCancel(ctx)
	ticking := make(chan struct{})
	go func() {
		defer close(ticking)
		t := time.NewTicker(c.ProgressEvery)
		defer t.Stop()
		for {
			select {
			case <-tick.Done():
				return
			case <-t.C:
			}
			mu.Lock()
			tokens := sum(used).Tokens()
			mu.Unlock()
			if halt, err := report(tick, tokens); err == nil && halt {
				stop(review.StatusCanceled, "")
			}
		}
	}()

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, min(64<<10, maxLine)), maxLine) // the limit is the larger of the two
	for scanner.Scan() {
		var e event
		if json.Unmarshal(scanner.Bytes(), &e) != nil {
			continue
		}
		if e.Type == "system" && e.Subtype == "init" && e.APIKeySource != "none" {
			stop(review.StatusFailed, fmt.Sprintf("stopped: claude was not using the subscription token (apiKeySource %q)", e.APIKeySource))
		}
		mu.Lock()
		switch e.Type {
		case "stream_event":
			switch ev := e.Event; ev.Type {
			case "message_start":
				current = ev.Message.ID
				used[current] = message{usage: ev.Message.Usage.review()}
			case "content_block_delta":
				m := used[current]
				m.bytes += len(ev.Delta.Text) + len(ev.Delta.PartialJSON)
				if ev.Delta.EstimatedTokens != nil {
					m.thinking += *ev.Delta.EstimatedTokens
				}
				used[current] = m
			case "message_delta":
				if ev.Usage != nil {
					used[current] = message{usage: ev.Usage.review()}
				}
			}
		case "assistant":
			m := used[e.Message.ID]
			m.usage = e.Message.Usage.review()
			used[e.Message.ID] = m
			for _, block := range e.Message.Content {
				if block.Type == "text" && block.Text != "" {
					text = block.Text
				}
			}
		case "result":
			result = &e
		}
		tokens := sum(used).Tokens()
		mu.Unlock()
		if tokens > job.TokenCap {
			stop(review.StatusCapped, fmt.Sprintf("stopped at the token cap of %d", job.TokenCap))
		}
	}
	if err := scanner.Err(); err != nil {
		// claude would block writing the rest of its output, and Wait would wait for it.
		stop(review.StatusFailed, "stopped: could not read claude's output: "+err.Error())
	}
	waitErr := cmd.Wait()
	stopTicking()
	<-ticking

	// The tokens are added after, whichever way the run ended.
	o := func() review.Outcome {
		switch {
		case stopStatus != "":
			return review.Outcome{Status: stopStatus, Result: text, Error: stopNote}
		case result != nil && !result.IsError:
			var out review.Output
			if err := json.Unmarshal(result.StructuredOutput, &out); err != nil || out.Review == "" {
				// claude may give up on the schema: its last text is all there is, without drafts.
				if strings.TrimSpace(result.Result) == "" {
					return review.Outcome{Status: review.StatusFailed, Error: "claude returned no answer"}
				}
				return review.Outcome{Status: review.StatusDone, Result: result.Result,
					Error: "claude didn't return its answer in the expected format: no comments were drafted for GitHub"}
			}
			drafts := out.Drafts()
			return review.Outcome{Status: review.StatusDone, Result: out.Review, Drafts: &drafts,
				Attention: out.ModelAttention(), Brief: out.Brief}
		case result != nil:
			return review.Outcome{Status: review.StatusFailed, Result: text, Error: result.Result}
		case errors.Is(context.Cause(ctx), errTimeout):
			return review.Outcome{Status: review.StatusFailed, Result: text, Error: "stopped after " + c.Timeout.String()}
		case ctx.Err() != nil:
			return review.Outcome{Status: review.StatusFailed, Result: text, Error: "stopped: the worker was shut down"}
		default:
			return review.Outcome{Status: review.StatusFailed, Result: text,
				Error: fmt.Sprintf("claude stopped without a result (%v): %s", waitErr, stderr.String())}
		}
	}()
	// The result's count is claude's own for the whole run. Without one, the messages' counts are
	// all there is: final for the messages that ended, estimated for the one claude was writing.
	u := sum(used)
	if result != nil && result.Usage != nil {
		u = result.Usage.review()
	}
	if result != nil {
		u.CostUSD = result.CostUSD
	}
	if u != (review.Usage{}) {
		o.Tokens, o.Usage = u.Tokens(), &u
	}
	return o
}

func sum(m map[string]message) review.Usage {
	var total review.Usage
	for _, msg := range m {
		u := msg.used()
		total.Input += u.Input
		total.CacheWrite += u.CacheWrite
		total.CacheRead += u.CacheRead
		total.Output += u.Output
		total.Thinking += u.Thinking
	}
	return total
}

// tail keeps the last max bytes written to it.
type tail struct {
	max int
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = t.buf[len(t.buf)-t.max:]
	}
	return len(p), nil
}

func (t *tail) String() string { return strings.TrimSpace(string(t.buf)) }
