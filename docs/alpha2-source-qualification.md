# Alpha.2 source qualification

The deployment fork uses Harness `0.4.0-alpha.2` at `f64db29cf08b7373cd9866eb13f80d630add8c20` from `https://github.com/later0day/deepseek-harness`. The fork merges the privacy-filtered official Alpha.2 source and retains its authentication and subagent extensions. `sourceCandidates` pins this exact source identity separately from the published-host matrix; neither the ordinary-user recommendation nor the npm release claim changes.

The source verifier packs the plugin, extracts it into a disposable profile, resolves the complete declared dependency closure against the built source workspace, and executes the runtime scenarios. It never resolves runtime imports from this plugin checkout's historical development SDK. The source path in `verify-runtime-e2e.mjs` uses the same package inventory and extraction procedure.

The Linux source run passed all ten scenarios against this exact fork commit: lifecycle, lifecycle cold restore, fallback, fallback cold restore, failure, captain idle wakeup, progressive entry, Web approval, protocol compatibility, and stability. Both request-error and request-finish failure events are covered; successful request-finish events do not trigger fallback.

Qualification is limited to the platforms and scenarios recorded by the verifier. Windows, published npm installation, real provider APIs, live user-data migration and Electron packaging require their own evidence.
