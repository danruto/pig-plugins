package nativeusage

import (
	"context"
	sdk "github.com/MichaelKinsy/PiG/extensions/sdk"

	"github.com/danruto/pig-plugins/extensions/pig-status/internal/usage"
	"github.com/danruto/pig-plugins/extensions/pig-status/status"
)

func Extension() *sdk.Extension {
	ext, err := status.New(status.Options{Collect: collect})
	if err != nil {
		panic(err)
	}
	return ext
}

func collect(ext *sdk.Extension, state *status.State) error {
	settings := usage.NewSettingsStore(settingsPath())
	initial, err := settings.Reload(context.Background())
	if err != nil {
		return err
	}
	repaint := func(ctx sdk.Context) { _ = state.Install(ctx) }
	runtime, err := Register(ext, Options{Client: usage.Client{}, Settings: initial.Settings.Collection(), Publish: state.Quota, Repaint: repaint})
	if err != nil {
		return err
	}
	settings.OnReload(func(state usage.SettingsState) {
		_ = runtime.Configure(state.Settings.Collection())
	})
	_ = status.TrackTokens(ext, state)
	registerCommands(ext, runtime, settings)
	return nil
}

func settingsPath() string {
	dir, err := sdk.AgentDir()
	if err != nil {
		return ""
	}
	return usage.SettingsPath(dir)
}
