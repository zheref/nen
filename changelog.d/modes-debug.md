### Added

- Optional `lifecycle.mode` on `nen/workflow.json` (`mvp-vibe` | `mvp-local` | `production`, default `production`). `nen schema check` reports `nen/workflow.json#lifecycle`; `nen debug lifecycle` prints it.
- `nen debug launch|canon|lifecycle`: open a worktree in the canonical IDE for its stack (Grok Build `--classic` IDE mode for TypeScript/Node, Xcode for every Apple platform, JetBrains mapping, Visual Studio on Windows / Rider elsewhere for .NET, Zed fallback), write debug configs without clobbering user files, refuse a live Amaterasu session collision, and print a one-line terminal handoff. When `grok-build` is missing, launch falls back to `cursor --classic` and warns that the `cursor` CLI may be deprecated.
- `nen wc merge --into <branch>`: local `git merge --no-ff` of a feature branch into a named integration branch; refuses a dirty tree and refuses the trunk unless `--allow-main`. `--allow-main` is valid only when `lifecycle.mode` is `mvp-local`.
