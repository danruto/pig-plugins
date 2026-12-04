package status

import (
	"encoding/json"
	"testing"
)

func TestSessionTokensSumsAssistantUsageAndSkipsEveryOtherEntry(t *testing.T) {
	cases := []struct {
		name    string
		entries []string
		model   string
		want    Tokens
	}{
		{
			name: "sums assistant usage including cache tokens and cost",
			entries: []string{
				`{"type":"message","message":{"role":"assistant","usage":{"input":10,"output":2,"cacheRead":3,"cacheWrite":4,"cost":{"total":0.5}}}}`,
				`{"type":"message","message":{"role":"assistant","usage":{"input":1,"output":1,"cost":{"total":0.25}}}}`,
			},
			model: "openai/gpt-4.1",
			want:  Tokens{Input: 11, Output: 3, CacheRead: 3, CacheWrite: 4, Cost: 0.75},
		},
		{
			name: "skips user messages, other entry types, malformed entries and missing usage",
			entries: []string{
				`{"type":"message","message":{"role":"user","usage":{"input":99}}}`,
				`{"type":"summary","message":{"role":"assistant","usage":{"input":99}}}`,
				`{"type":"message","message":{"role":"assistant","usage":{"input":"invalid"}}}`,
				`not json`,
				`{"type":"message","message":{"role":"assistant"}}`,
			},
			model: "openai/gpt-4.1",
			want:  Tokens{},
		},
		{
			name: "skips tool entries and non-message entry types",
			entries: []string{
				`{"type":"tool","message":{"role":"assistant","usage":{"input":900,"output":900,"cacheRead":900,"cacheWrite":900,"cost":{"total":9}}}}`,
				`{"type":"session"}`,
			},
			model: "openai/gpt-4.1",
			want:  Tokens{},
		},
		{
			name: "keeps valid usage after an invalid entry",
			entries: []string{
				`{"type":"message",`,
				`{"type":"message","message":{"role":"assistant","usage":{"input":100,"output":20,"cacheRead":30,"cacheWrite":5,"cost":{"total":0.5}}}}`,
			},
			model: "openai/gpt-4.1",
			want:  Tokens{Input: 100, Output: 20, CacheRead: 30, CacheWrite: 5, Cost: 0.5},
		},
		{
			name:    "claude-bridge provider reports the subscription plan",
			entries: []string{`{"type":"message","message":{"role":"assistant","usage":{"output":5}}}`},
			model:   "claude-bridge/anthropic",
			want:    Tokens{Output: 5, Subscription: true},
		},
		{
			name:    "a claude-bridge-qualified model reports the subscription plan",
			entries: []string{`{"type":"message","message":{"role":"assistant","usage":{"input":100,"output":20,"cacheRead":30,"cacheWrite":5,"cost":{"total":0.5}}}}`},
			model:   "claude-bridge/claude-sonnet-4-5",
			want:    Tokens{Input: 100, Output: 20, CacheRead: 30, CacheWrite: 5, Cost: 0.5, Subscription: true},
		},
		{
			name:    "an openai model never claims the plan",
			entries: []string{`{"type":"message","message":{"role":"assistant","usage":{"input":100,"output":20,"cacheRead":30,"cacheWrite":5,"cost":{"total":0.5}}}}`},
			model:   "openai/gpt-4.1",
			want:    Tokens{Input: 100, Output: 20, CacheRead: 30, CacheWrite: 5, Cost: 0.5},
		},
		{
			name:    "an anthropic model never claims the plan",
			entries: []string{`{"type":"message","message":{"role":"assistant","usage":{"input":100,"output":20,"cacheRead":30,"cacheWrite":5,"cost":{"total":0.5}}}}`},
			model:   "anthropic/claude-sonnet-4-5",
			want:    Tokens{Input: 100, Output: 20, CacheRead: 30, CacheWrite: 5, Cost: 0.5},
		},
		{
			name: "times only replies with a duration and output, so stalls and errors do not skew the rate",
			entries: []string{
				`{"type":"message","message":{"role":"assistant","durationMs":2000,"usage":{"output":100}}}`,
				`{"type":"message","message":{"role":"assistant","durationMs":2000.5,"usage":{"output":50}}}`,
				`{"type":"message","message":{"role":"assistant","durationMs":9000,"usage":{"output":0}}}`,
				`{"type":"message","message":{"role":"assistant","usage":{"output":30}}}`,
			},
			model: "openai/gpt-4.1",
			want:  Tokens{Output: 180, TimedOutput: 150, GenerationMs: 4000.5},
		},
		{
			name:  "an unqualified model name never claims the plan",
			model: "claude-bridge",
			want:  Tokens{},
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			entries := make([]json.RawMessage, 0, len(test.entries))
			for _, entry := range test.entries {
				entries = append(entries, json.RawMessage(entry))
			}
			if got := sessionTokens(entries, test.model); got != test.want {
				t.Fatalf("tokens=%+v want %+v", got, test.want)
			}
		})
	}
}
