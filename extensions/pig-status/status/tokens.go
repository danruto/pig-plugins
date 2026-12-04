package status

import (
	"encoding/json"
	"strings"

	sdk "github.com/MichaelKinsy/PiG/extensions/sdk"
)

func TrackTokens(ext *sdk.Extension, state *State) error {
	for _, event := range []string{"session_start", "turn_end", "agent_end", "model_select", "session_tree", "session_compact"} {
		ext.OnEvent(event, func(ctx sdk.Context, _ map[string]any) (any, error) {
			entries, err := ctx.GetEntries()
			if err != nil {
				return nil, err
			}
			state.Tokens(sessionTokens(entries, ctx.ModelQualified()))
			return nil, state.Install(ctx)
		})
	}
	return nil
}

func sessionTokens(entries []json.RawMessage, model string) Tokens {
	tokens := Tokens{Subscription: strings.HasPrefix(model, "claude-bridge/")}
	for _, entry := range entries {
		var message sessionMessage
		if err := json.Unmarshal(entry, &message); err != nil {
			continue
		}
		if message.Type != "message" || message.Message.Role != "assistant" {
			continue
		}
		used := message.Message.Usage
		tokens.Input += used.Input
		tokens.Output += used.Output
		tokens.CacheRead += used.CacheRead
		tokens.CacheWrite += used.CacheWrite
		tokens.Cost += used.Cost.Total
		if message.Message.DurationMs > 0 && used.Output > 0 {
			tokens.TimedOutput += used.Output
			tokens.GenerationMs += message.Message.DurationMs
		}
	}
	return tokens
}

type sessionMessage struct {
	Type    string `json:"type"`
	Message struct {
		Role  string `json:"role"`
		Usage struct {
			Input      int `json:"input"`
			Output     int `json:"output"`
			CacheRead  int `json:"cacheRead"`
			CacheWrite int `json:"cacheWrite"`
			Cost       struct {
				Total float64 `json:"total"`
			} `json:"cost"`
		} `json:"usage"`
		DurationMs float64 `json:"durationMs"`
	} `json:"message"`
}
