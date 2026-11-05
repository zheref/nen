<!-- GENERATED FILE -- DO NOT EDIT. Run `bun run matrix` and commit the result. -->

# Stack matrix

**This page is generated.** `bun run matrix` renders it from `profiles/*.json`, the bundled profiles pack, and a test in this repository's own suite re-renders it and compares byte for byte -- so it cannot quietly go stale, and a hand edit fails the build. Change the pack, not the page.

**Anonymized provenance.** Source-snapshot aliases preserve the inventory’s original observations and file/line references; they do not name live public repositories or assert new live verification.

**What it is.** For each stack the pack knows, reference commands observed in product repositories or explicitly recommended with a reproducible fixture, each with its source and adoption status stated. It is a CATALOGUE, not an authority: the only thing nen ever executes is the target repository's own `nen/contract.json`, and this page exists so that whoever writes one has somewhere honest to start. For the question *"what does THIS checkout support"*, ask `nen shu detect --repo <path>`; this page answers *"what does the pack know"*.

**Empty cells are first-class.** A verb with neither observed implementation nor a validated adoption recipe is `unsupported` with its reason, never a plausible command nobody has run.

## Placeholders

**A command in this page is a SHAPE, not a runnable line.** A row that reads `xcodebuild -project {project} -scheme {scheme}` is true of every repository of that stack and executable in none of them, because the project and the scheme are that repository's. Every `{...}` below is a hole *you* fill.

**Where the value comes from.** All but one are **declaration-supplied**: your `nen/contract.json` states them, and the pack never contributes one -- a version or a path from this catalogue reaching a spawned command is the exact thing this repository's own test suite fails the build over. The exception is marked `host-conditional`, which nen resolves itself from `process.platform`.

**An unsubstituted token is refused, not run.** nen's executor treats a `{...}` that survives into an argv as an error, so copying a row verbatim fails loudly rather than invoking something with a brace in it. The set is closed: the pack's loader refuses a profile that uses a token this table does not list.

| token | supplied by | meaning |
| --- | --- | --- |
| `{app}` | declaration-supplied | the workspace an end-to-end or Storybook command is filtered to, in a monorepo whose root script fans out. |
| `{archiveScript}` | declaration-supplied | the repository's own archive script, as a path relative to the repository root -- the script is that repository's, not this stack's. |
| `{browserPath}` | declaration-supplied | the installed browser binary an archive step probes for, as an absolute path -- the probe is for presence, and the location is the machine's. |
| `{destination}` | declaration-supplied | an `xcodebuild -destination` argument, in either of its two forms: `id=<udid>`, or a `platform=...,name=...,OS=...` selector. |
| `{gw}` | **host-conditional** | the repository's Gradle wrapper: `./gradlew` on darwin and linux, `gradlew.bat` on win32. THE ONE TOKEN NEN RESOLVES ITSELF, from `process.platform` -- a lane with no wrapper is a finding, never an install. |
| `{name}` | declaration-supplied | the test-case name in an `-only-testing:<target>/<name>` selector, for the local subset form. |
| `{packageManager}` | declaration-supplied | the declaration's own `packageManager` PIN, `<name>@<version>`, as corepack activates it. Distinct from `{pm}`, and the distinction is the point: this one carries a VERSION, and a version in an install argv may only ever come from the declaration. |
| `{package}` | declaration-supplied | one workspace package the command runs for. The row is templated because the command runs ONCE PER PACKAGE, and the package names are the repository's. |
| `{platform}` | declaration-supplied | the native lane an `expo run:<platform>` targets. Neither lane is the other's default, so the pack templates rather than picks. |
| `{pm}` | declaration-supplied | the repository's package-manager EXECUTABLE, from its own `packageManager` field. The command name only; the pinned version is `{packageManager}`. |
| `{project}` | declaration-supplied | the project file the build addresses: an Xcode project -- and, for a workspace-based repository, the flag changes with it -- or the .NET project or solution a build is pointed at. One token, because it is one hole: the file this repository builds, which only this repository knows. |
| `{resultBundle}` | declaration-supplied | the `.xcresult` bundle path a test run writes and the coverage step then reads. The same value in both steps, which is why the row is a two-step cell and not two rows. |
| `{scheme}` | declaration-supplied | the Xcode scheme to build, test or archive. |
| `{simUdid}` | declaration-supplied | the UDID of the simulator the run is pinned to. CI creates and boots one per runner; a name-based destination is the other observed form. |
| `{testTarget}` | declaration-supplied | the test target in an `-only-testing:<target>/<name>` selector, for the local subset form. |
| `{unitTestTask}` | declaration-supplied | the repository's own JVM unit-test Gradle task, module path included -- the module name is that repository's, not this stack's. |
| `{workload}` | declaration-supplied | the Visual Studio workload id a `vswhere -requires` probe asks for. It names what must be INSTALLED, and the probe never installs it. |

## Legend

| cell | meaning |
| --- | --- |
| ✓ `command` | the pack carries a reference command for this verb |
| ✓ delegates to ... | the verb's work is another verb's, named -- and the named rows are in this same table |
| D declared-only (...) | the verb is REAL for this stack and the observed repositories disagree about what it means, so the pack proposes NO default and the declaration must say |
| — ... | unsupported, with the short reason. The full reason and its citation are in the stack's own section |

The **host** column is the platform allowlist every verb of that stack shares (`any` when it is every platform nen publishes a binary for), and **template** is the scaffold template the stack has a name for. Both are stated in full in the stack's own section.

## Summary grid

| stack | host | template | `detect` | `build` | `test` | `ui-test` | `lint` | `typecheck` | `archive` | `release` | `dev` | `run` | `deploy` | `coverage` | `tools` | `warmup` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `compose-desktop` | any | `minimal` | D declared-only (markers, no spawn) | — no command in the tree | — no command in the tree | — no command in the tree | — no command in the tree | — the compiler checks types | — formats declared, never invoked | — no command in the tree | — no command in the tree | ✓ `{gw} run` | — no command in the tree | — nothing to instrument | D declared-only (verify-only, all of it) | D declared-only (git half only) |
| `dotnet-winui` | win32 | `minimal` | D declared-only (markers, no spawn) | ✓ `dotnet build {project} -c Debug` | ✓ `dotnet test {project}` | — no command in the repo | — no command in the repo | — the compiler checks types | — MSIX is a GUI gesture | — no command in the repo | — no command in the repo | — no command in the repo | — no command in the repo | — coverlet present, unused | D declared-only (SDK gated, IDE never) | D declared-only (git half, then what is declared) |
| `expo` | any | `minimal` | D declared-only (markers, no spawn) | ✓ `{pm} run build` | ✓ `{pm} exec -- jest --ci` | ✓ `maestro test .maestro` | ✓ `expo lint` | — configured, never run | ✓ `{pm} run archive` | — no release lane at all | ✓ `expo start` | ✓ `expo run:{platform}` | — no deploy target | ✓ `{pm} exec -- jest --ci --coverage` | ✓ `corepack enable` then `corepack prepare {packageManager} --activate` | ✓ delegates to `build`, `test` |
| `gatsby` | any | `full` | D declared-only (markers, no spawn) | ✓ `gatsby build` | ✓ `node node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --json --outputFile=jest-results.json` | — no UI runner at all | — no linter at all | — no types to check | ✓ `node {archiveScript}` | — no release lane at all | ✓ `gatsby develop` | ✓ `gatsby serve` | ✓ `node {archiveScript}` then `gh-pages -d public -b gh-pages --dotfiles` | ✓ `node node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --coverage --coverageReporters=lcov --coverageDirectory=coverage` | D declared-only (verify-only, all of it) | ✓ delegates to `build` |
| `gradle-android` | any | `minimal` | D declared-only (markers, no spawn) | ✓ `{gw} assembleDebug --stacktrace` | ✓ `{gw} verifyPaparazziDebug {unitTestTask} --stacktrace` | ✓ `{gw} verifyPaparazziDebug` | ✓ `{gw} :app:lintDebug --stacktrace` | — the compiler checks types | — release type, no signing | — no release lane at all | — no installDebug, no run | — no local run lane | — no deploy target | — no coverage plugin | D declared-only (components only) | ✓ delegates to `build`, `test` |
| `nextjs` | any | `full` | D declared-only (markers, no spawn) | ✓ `{pm} turbo run build` | ✓ `{pm} turbo run test` | D declared-only (two meanings) | ✓ `{pm} exec biome check .` then `{pm} turbo run lint` | ✓ `{pm} -r exec tsc --noEmit` | D declared-only (evidence, not an artifact) | — declared n/a in the repo | ✓ `{pm} turbo run dev` | ✓ `next start` | D declared-only (three shapes, no default) | ✓ `{pm} --filter {package} test:coverage` | ✓ `corepack enable` then `corepack prepare {packageManager} --activate` | ✓ delegates to `build`, `test` |
| `prose` | any | `prose` | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat | — caller-declared seat |
| `xcode-ios` | darwin | `minimal` | D declared-only (markers, no spawn) | ✓ `xcodebuild -project {project} -scheme {scheme} -destination {destination} -configuration Debug build` | ✓ `xcodebuild -project {project} -scheme {scheme} -destination id={simUdid} -enableCodeCoverage YES -skipMacroValidation test` | — targets exist, never run | D declared-only (two meanings, one repo) | — the compiler checks types | — no xcodebuild archive | — no release lane at all | — a GUI gesture | — no simctl install/launch | — db migration, not an app | ✓ `xcodebuild -project {project} -scheme {scheme} -destination id={simUdid} -enableCodeCoverage YES -skipMacroValidation -resultBundlePath {resultBundle} test` then `xcrun xccov view --report --json {resultBundle}` | D declared-only (verify-only, all of it) | ✓ delegates to `build`, `test` |

**Read it honestly, and over the right cells.** 11 of the 14 verbs name a command a repository RUNS; the other 3 describe what nen does *around* a build -- a marker match, a toolchain report, a delegation to two of these same rows -- and counting them in flatters the ratio in both directions at once. Over the **88** stack × verb cells the 11 command verbs make: **52 are unsupported**, 4 are declared-only, and 32 carry a command. These counts describe the catalogue, including explicitly identified adoption recommendations; they do not say a consumer has adopted or verified every command.

The remaining 24 cells are those 3 rows: 7 carry something to run, 14 are declared-only and 3 are unsupported. They are worth reading and they are not builds.

---

## `compose-desktop` -- Compose Desktop

**Host:** any host to `run`; PACKAGING is per-format -- `packageDmg` needs macOS, `packageMsi` needs Windows, `packageDeb` needs Linux. That is a host constraint (exit 3), not a tool nen can supply.

**Scaffold template:** `minimal` -- Existing native trees receive the standard stack CI workflow.

**Coverage report (advisory, never opened):** none recorded -- No test command exists to instrument, so nothing writes a report. The JVM convention, once one does, is a JaCoCo XML under the module's own build tree -- named by the declaration, because the module layout is the repository's. (this profile's own `coverage` row (SampleDesktop/program/, inventory sweep))

**Default deploy target (proposed only where declared nonProduction):** none recorded -- No deploy command or destination exists anywhere in the observed lane. (this profile's own `deploy` row (SampleDesktop/program/ inventory sweep))

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | declared-only | Detection is a marker match, not a spawned command: this lane's own Gradle wrapper, its own settings file, and a build file carrying a `compose.desktop` block. *(source: markers)* |
| `build` | unsupported | This lane has no CI, no Makefile and no documentation naming a command. Only `run` exists. *(source: SampleDesktop/program/ (inventory sweep))* |
| `test` | unsupported | This lane has no CI, no Makefile and no documentation naming a command. *(source: SampleDesktop/program/ (inventory sweep))* |
| `ui-test` | unsupported | This lane has no CI, no Makefile and no documentation naming a command. *(source: SampleDesktop/program/ (inventory sweep))* |
| `lint` | unsupported | This lane has no CI, no Makefile and no documentation naming a command. *(source: SampleDesktop/program/ (inventory sweep))* |
| `typecheck` | unsupported | The Kotlin compiler IS the type check; this lane names no command at all, and a separate checking step does not exist on this stack. *(source: SampleDesktop/program/ (inventory sweep))* |
| `archive` | unsupported | `targetFormats(TargetFormat.Dmg, TargetFormat.Msi, TargetFormat.Deb)` is declared, so the tasks exist -- but NO COMMAND STRING FOR THEM APPEARS ANYWHERE IN THE REPOSITORY, and each format is host-locked. Proposing one would be nen inventing a release path. *(source: SampleDesktop/program/build.gradle.kts:31)* |
| `release` | unsupported | This lane has no CI, no Makefile and no documentation naming a command. *(source: SampleDesktop/program/ (inventory sweep))* |
| `dev` | unsupported | This lane has no CI, no Makefile and no documentation naming a command. The one invocation that exists is `run`. *(source: SampleDesktop/program/ (inventory sweep))* |
| `run` | `{gw} run` | The ONLY invocation that exists for this lane, and it exists only as an IDE run configuration -- not in CI, not in a Makefile, not in prose. *(source: SampleDesktop/program/.run/desktop.run.xml:11-15)* |
| `deploy` | unsupported | This lane has no CI, no Makefile and no documentation naming a command. *(source: SampleDesktop/program/ (inventory sweep))* |
| `coverage` | unsupported | Same reason as `test`: no test command exists to instrument in the first place. *(source: SampleDesktop/program/ (inventory sweep))* |
| `tools` | declared-only | All verify-only. A JDK (probe `java -version`) and the lane's OWN Gradle wrapper at 8.7 -- a DIFFERENT wrapper from the repository root's 9.5.1, which is itself the clearest argument for a per-lane toolchain block. Nothing to install: the wrapper is in the tree and the JDK is the host's. Packaging additionally needs the host that matches the format, which is a `hosts` constraint (exit 3), not a tool nen can supply. *(source: SampleDesktop/program/gradle/wrapper/gradle-wrapper.properties)* |
| `warmup` | declared-only | The git steps still run -- classify, discard, fetch and branch are stack-independent -- but the build-verification step has nothing to delegate to, so `warmup` reports "no build command for this lane" rather than failing. *(source: this profile's own build row (unsupported))* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `darwin`, `linux`, `win32` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `settings.gradle{,.kts}` |  | the lane's OWN settings file, not the repository root's -- SampleDesktop's `program/` is a wholly separate build inside an Android repository, with its own wrapper and its own settings file (program/settings.gradle.kts). It carries no `contains`, and that is a CORRECTION: the Compose Multiplatform plugin id is applied in the build file, not in the settings file, so a `contains` here named a literal the observed lane's settings file does not have. |
| `build.gradle{,.kts}` | `compose.desktop` | the refinement that makes it desktop rather than Android: the desktop packaging block. THE LITERAL IS THE BLOCK'S RECEIVER, `compose.desktop`, and not `compose.desktop.application`, which is the block's NAME and appears in no build file on earth -- the DSL spells it `compose.desktop { application { ... } }` (SampleDesktop/program/build.gradle.kts), so the dotted form was a marker that could never match. |

### Toolchain minimums (advisory)

What nen has been *tested* against, never what it installs: the pin an install would use is the target repository's own, and this column can never contribute one. **Pin read from** names the file `nen shu detect` reads a *target* repository's own version out of -- where a tree states one, that version is proposed and nothing else; where it does not, the entry is withheld with the reason rather than invented. **Host tool** is the one flag that widens what `detect` proposes: the program this entry probes for is the stack's own driver, supplied by the host, so a row naming it is confirmed by this entry instead of by a `package.json` its ecosystem does not have.

| tool | pack minimum | probe | version from | installer | pin read from | host tool | why / source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `gradle` | `8.7` | `{gw} --version` | `first-semver-on-stdout` | `wrapper` | -- | no | NOTHING TO INSTALL: this lane resolves its OWN wrapper, pinned at 8.7 -- a different wrapper from the repository root's 9.5.1, in the same tree. Two lanes, two Gradle versions, one repository: this row is why `toolchain` is a per-lane block and not a per-repository one. *(source: SampleDesktop/program/gradle/wrapper/gradle-wrapper.properties)* |
| `jdk` | presence only | `java -version` | `first-semver-on-stderr` | `verify-only` | -- | no | The host's JDK. This lane pins no version anywhere, so the pack states presence only. `java -version` writes to STDERR, which is why the reader is the stderr one. *(source: SampleDesktop/program/ (no toolchain pin in the tree))* |

### Notes

- THIS LANE IS THE CLEAREST ARGUMENT IN THE INVENTORY FOR PER-LANE STACKS. It lives inside a repository whose every other verb is Android, with `rootProject.name = "kro-windows"`, its own wrapper, and inclusion by no workflow and no other build. A per-repository stack model gets it wrong by construction -- and so would a per-repository toolchain model, since the two lanes pin different Gradle versions in the same tree.

---

## `dotnet-winui` -- .NET / WinUI 3

**Host:** win32 only, and specifically Windows with Visual Studio 2022 (17.10+). The target framework needs the Windows 10 SDK 22621; `<UseWinUI>true</UseWinUI>` plus `<EnableMsixTooling>true</EnableMsixTooling>` need the Windows App SDK tooling; and the solution's deploy entries and MSIX launch profile are Visual Studio DEPLOYMENT GESTURES. Not cross-compilable from macOS or Linux.

**Scaffold template:** `minimal` -- Existing native trees receive the standard stack CI workflow.

**Coverage report (advisory, never opened):** none recorded -- The collector this test project already references writes `TestResults/<run guid>/coverage.cobertura.xml` -- a directory named after a fresh GUID per run, so there is no fixed path to record and the declaration names the one its own run produces (or the results directory it pins). The FORMAT is Cobertura XML, which nen reads. (this profile's own `coverage` row (SampleWindows/FixtureCoreTests/FixtureCoreTests.csproj, `coverlet.collector` 6.0.2))

**Default deploy target (proposed only where declared nonProduction):** none recorded -- The only deployment entries are Visual Studio gestures, not a destination with a command line, so there is no conventional target name. (this profile's own `deploy` row (SampleWindows solution deploy entries))

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | declared-only | Detection is a marker match, not a spawned command: `*.sln` or `*.csproj`, refined to THIS stack only by `<UseWinUI>true</UseWinUI>`. *(source: SampleWindows/SampleWindows.csproj:13)* |
| `build` | `dotnet build {project} -c Debug` | THE ONE ROW IN THIS PROFILE THAT IS NOT READ OFF THE TREE, and it says so. NOTHING IN SampleWindows INVOKES A COMMAND -- no Makefile, no `.cmd` / `.ps1` / `.sh`, no `nuget.config`, no `Directory.Build.props`, and no `.github/` directory at all; every action is a Visual Studio GUI gesture. This row is the .NET SDK's own documented entry point, approved as decisions v3 q7 for exactly that reason: it is the one line that is true of every SDK-style project rather than of one repository's conventions. `-c Debug` is stated rather than left off because the SDK's default is itself a convention, and a build whose configuration nen did not state is a build nen cannot describe. MSIX PACKAGING STAYS `unsupported` -- see the `archive` row: it needs a signing identity, a publish profile and a platform this repository states nowhere, and it is a Visual Studio gesture rather than a command line. *(source: decisions v3 q7 (approved) for the command itself; `-c Debug` argued in PR #132 as an ADDITION to that approval, which named no configuration. SampleWindows/SampleWindows.csproj:13 (UseWinUI), Properties/launchSettings.json:3-8 (the GUI gestures this replaces))* |
| `test` | `dotnet test {project}` | THE ONE ROW HERE THE MAINTAINER HAS NOT APPROVED, and it says so rather than borrowing `build`'s approval. Decisions v3 q7 and the v4 approval both speak about `dotnet build` ONLY -- "dotnet build-only is acceptable with MSIX packaging left unsupported" -- and the stack-matrix draft lists `test` among the unsupported cells. It is proposed here because it is the SDK's own documented entry point, because it is GATED by this profile's `crossChecks` so it appears only where the tree carries a test project, and because a SampleWindows maintainer who has one is better served by a row they can see and delete than by a cell that says nothing. A maintainer who disagrees deletes this row and the grid returns to the approved shape. NOT an observed command: no command anywhere in SampleWindows invokes it, even though `FixtureCoreTests/FixtureCoreTests.csproj` is a real test project referencing `coverlet.collector`. It carries no `--collect` argument for that reason: coverage is its own verb, and this profile's `coverage` row states why it stays unsupported. The row is GATED by this profile's `crossChecks` entry, so a tree with no test project gets the reason instead of a command that would exit 0 having tested nothing. *(source: argued in PR #132; NOT in the v3 q7 / v4 approval, which speaks only about `dotnet build`; gated on a test project existing. Evidence for the gate: SampleWindows/FixtureCoreTests/FixtureCoreTests.csproj)* |
| `ui-test` | unsupported | NOTHING IN THE REPOSITORY INVOKES A COMMAND. *(source: SampleWindows (inventory sweep))* |
| `lint` | unsupported | NOTHING IN THE REPOSITORY INVOKES A COMMAND. *(source: SampleWindows (inventory sweep))* |
| `typecheck` | unsupported | The C# compiler IS the type check: `dotnet build` reports every type error, and no separate checking step exists on this stack. *(source: SampleWindows (inventory sweep))* |
| `archive` | unsupported | MSIX PACKAGING IS UNSUPPORTED, AND STAYS UNSUPPORTED -- decisions v3 q7 approved `dotnet build` alone and left this row exactly where it was. NOTHING IN THE REPOSITORY INVOKES A COMMAND: packaging is a Visual Studio gesture (`HasPackageAndPublishMenu true`, with an MSIX launch profile), and the three things it would need -- a Platform, a signing identity and a publish profile -- are stated nowhere here. `<AppxPackageSigningEnabled>False</AppxPackageSigningEnabled>` and a `<PublishProfile>` naming profiles that do not exist are what the tree says instead. *(source: SampleWindows/SampleWindows.csproj:133; Properties/launchSettings.json:3-8)* |
| `release` | unsupported | NOTHING IN THE REPOSITORY INVOKES A COMMAND, and signing is disabled outright (`<AppxPackageSigningEnabled>False</AppxPackageSigningEnabled>`). *(source: SampleWindows/SampleWindows.csproj:17)* |
| `dev` | unsupported | NOTHING IN THE REPOSITORY INVOKES A COMMAND. Running is a Visual Studio launch profile. *(source: SampleWindows/Properties/launchSettings.json:3-8)* |
| `run` | unsupported | NOTHING IN THE REPOSITORY INVOKES A COMMAND. *(source: SampleWindows/Properties/launchSettings.json:3-8)* |
| `deploy` | unsupported | NOTHING IN THE REPOSITORY INVOKES A COMMAND. The solution's `.Deploy.0` entries are Visual Studio deployment gestures, not a command line. *(source: SampleWindows (solution deploy entries))* |
| `coverage` | unsupported | Unsupported -- but NOT a pure invention like an msbuild line would be. The test project already references `coverlet.collector` (`Version="6.0.2"`) as a real `PackageReference`, so the dependency a `--collect:"XPlat Code Coverage"` run needs is already in the tree. What is missing is the other half: no command anywhere in the repository invokes it, no report path is stated, and nen does not yet parse coverlet's Cobertura output. Real tooling, zero usage -- which is why `test` carries no `--collect` argument either. *(source: SampleWindows/FixtureCoreTests/FixtureCoreTests.csproj)* |
| `tools` | declared-only | The only stack whose one installable entry is GATED, and whose IDE can never be installed. .NET SDK -- installer `dotnet-install` (POSIX/Windows script) or `winget install Microsoft.DotNet.SDK.<n> --version <pin>`; the ONLY installer in the whole set that fetches and executes vendor code, which is why it is gated by residual question (d) and ships verify-only in the first release. The complication this row must carry: THERE IS NO `global.json`, so the build floats on whatever SDK is installed and the declaration has to state a pin nothing in the repository states. Visual Studio 2022 + Windows App SDK -- verify-only; probe `vswhere -latest -products * -requires <workload>` and report the workload id. nen never `winget install`s a 40 GB IDE. Windows 10 SDK 22621 -- verify-only; it arrives with the VS workload, so the row points at the workload rather than at a separate install. *(source: SampleWindows/SampleWindows.csproj:13, :133; no global.json in the tree)* |
| `warmup` | declared-only | The git steps run -- classify, discard, fetch and branch are stack-independent. What the verification half delegates to is whatever the DECLARATION ends up carrying for `build` and `test`, and on this stack both are conditional: `build` needs a project file this repository's own tree resolves to one of, and `test` needs a test project. Where either row was withheld, `warmup` reports that rather than failing. *(source: this profile's own build and test rows (both conditional))* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `win32` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `*.csproj` | `<UseWinUI>true</UseWinUI>` | THE REFINEMENT IS THE MARKER. A `*.csproj` or `*.sln` alone identifies .NET, which is not this stack; `<UseWinUI>true</UseWinUI>` is what makes it WinUI 3. |
| `*.sln` |  | the solution, present but not sufficient: it must be refined by the WinUI property above. |
| `*.slnx` |  | THE XML SOLUTION FORMAT Visual Studio 17.10 introduced, recorded for the same reason and with the same weight as `*.sln`: present, corroborating, never sufficient. It is listed because a tree that has migrated to it and states nothing else carried NO second marker at all, and the absence read as `nen has not heard of this file` -- which was true and said nowhere. |

### How `{project}` is answered

The file this repository builds -- and NOTHING in SampleWindows names one: there is no Makefile, no `.cmd` / `.ps1` / `.sh` and no `.github/`, so the only statement of it is the tree itself. Where the tree does not resolve to exactly one file at either rank, the row is withheld with the candidates named: `nen shu detect` resolves no ambiguity, and picking one of two solutions is picking which application this repository is. The ranks below are tried **in order**; the first one the lane's own tree resolves to exactly ONE file answers the token, and a rank matching several is an ambiguity `nen shu detect` reports rather than resolves.

| rank | pattern | must contain | why this rank |
| --- | --- | --- | --- |
| 1 | `*.sln` |  | THE SOLUTION WINS WHEN THERE IS ONE, and the reason is what a solution IS: the repository's own list of the projects a build addresses, in its own order. `dotnet build <solution>` is what the Visual Studio gesture this stack lives by actually does, and pointing the build at one project of a multi-project tree would be nen choosing a subset the repository never chose. SampleWindows has one solution and three project files, which is exactly the shape this preference is for. |
| 2 | `*.slnx` |  | THE SAME ARGUMENT, IN THE FORMAT THAT REPLACES IT, and BELOW the classic one on purpose. A tree carrying both is a tree MID-MIGRATION, and the `.sln` is the file every tool in this ecosystem still reads today -- preferring the newer one would change what a build addresses on the day somebody adds a file, which is exactly the kind of decision `detect` does not make for a repository. A tree carrying only a `.slnx` has no such conflict and it answers. |
| 3 | `*.csproj` | `<UseWinUI>true</UseWinUI>` | ONLY WHERE NO SOLUTION EXISTS. A single-project tree has nothing to aggregate, so the project file IS the build. The refinement is kept from the marker deliberately: the file that answers the token is the file that identified the stack, and a bare `*.csproj` here would let a test project or a library answer for the application. |

### Project references

The element and attribute `nen shu detect` reads a path out of. A reference that resolves to a file **inside** the repository becomes a `path` precondition nen ASSERTS and never performs; one that escapes the tree, or that nen cannot resolve at all (an MSBuild property, a wildcard, a `;`-list, an entity), **withholds** every row this stack's tokens fill, with the value quoted verbatim.

| in files matching | element | attribute | why |
| --- | --- | --- | --- |
| `*.csproj` | `<ProjectReference>` | `Include` | THE ONE ELEMENT THAT CAN POINT OUT OF THE REPOSITORY. FixtureCore/FixtureCore.csproj:10 carries `<ProjectReference Include="..\..\Bankai\C#\BankaiCore\BankaiCore\BankaiCore.csproj" />` -- a path that ESCAPES THE REPOSITORY to a sibling clone of zheref/Bankai. No submodule, no NuGet package and no restore step fetches it, so the solution will not load unless that repository is cloned as a sibling directory, and NEN NEVER CLONES ONE. A path outside the repository is not a precondition nen can even state: every path a declaration names is resolved against the repository root and one that escapes it is refused by name. So a build depending on such a reference is WITHHELD with the reference quoted, never proposed with a precondition that could not hold. A reference that stays inside the tree is the opposite case and becomes a `path` precondition nen asserts and never performs. |

### Cross-checks for `test`

SampleWindows DOES carry a test project (`FixtureCoreTests/FixtureCoreTests.csproj`, which references `coverlet.collector` 6.0.2), and NO COMMAND ANYWHERE IN THAT REPOSITORY INVOKES `dotnet test` -- so the row is the SDK's documented entry point rather than an observed one, and it is proposed only where the tree itself shows something to run. THE EVIDENCE FILE IS ALSO WHAT THE ROW ADDRESSES, and that is not a detail: `{project}` for `build` is the solution or the application, and pointing `dotnet test` at either of those runs a command that builds and then reports there is nothing to test. The project that CARRIES the tests is the project the test row names, which is why this entry answers the token itself. Any ONE of the following matching in the lane's tree is the evidence; without it the row is withheld with this reason, and the file that carries it is also what answers `{project}` for `test` -- several of them are an ambiguity rather than a choice.

| pattern | must contain | why |
| --- | --- | --- |
| `*.csproj` | `Microsoft.NET.Test.Sdk` | the package the SDK itself requires before `dotnet test` will discover anything in a project: without it the command runs and finds no tests, which is a pass that means nothing. |
| `*.csproj` | `xunit` | one of the three test frameworks the .NET SDK's own project templates ship; a project referencing it is a test project whatever else it is called. |
| `*.csproj` | `NUnit` | the second of those three. The list is an OR: these are three spellings of one fact about a tree, not three requirements. |
| `*.csproj` | `MSTest` | the third. `MSTest.TestAdapter` and `MSTest.TestFramework` both carry it, so the shorter literal covers the pair without naming either. |

### Toolchain minimums (advisory)

What nen has been *tested* against, never what it installs: the pin an install would use is the target repository's own, and this column can never contribute one. **Pin read from** names the file `nen shu detect` reads a *target* repository's own version out of -- where a tree states one, that version is proposed and nothing else; where it does not, the entry is withheld with the reason rather than invented. **Host tool** is the one flag that widens what `detect` proposes: the program this entry probes for is the stack's own driver, supplied by the host, so a row naming it is confirmed by this entry instead of by a `package.json` its ecosystem does not have.

| tool | pack minimum | probe | version from | installer | pin read from | host tool | why / source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `dotnet-sdk` | presence only | `dotnet --version` | `first-semver-on-stdout` | `dotnet-install` | `global.json` at `sdk.version` | **yes** | THE ONLY INSTALLER IN THE SET THAT FETCHES AND EXECUTES VENDOR CODE, which is why it is gated by residual question (d) and ships VERIFY-ONLY in the first release. There is NO `global.json` in the repository, so no pin exists to carry and the pack states no minimum: the declaration must state one, and nen never installs "latest". *(source: SampleWindows (no global.json; target framework net8.0-windows10.0.22621.0))* |
| `visual-studio` | `17.10` | `vswhere -latest -products * -requires {workload}` | `first-semver-on-stdout` | `verify-only` | -- | no | Visual Studio 2022 17.10+ with the Windows App SDK tooling, which also brings the Windows 10 SDK 22621 -- so the row points at the WORKLOAD rather than at a separate SDK install. nen probes and reports the workload id a human installs; it never `winget install`s a 40 GB IDE. *(source: SampleWindows/SampleWindows.csproj:13 (UseWinUI), :133 (packaging menu))* |

### Notes

- TWO ROWS IN THIS PROFILE ARE NOT OBSERVED, AND THEY ARE NOT EQUALLY APPROVED. `build` and `test` name the .NET SDK's own documented entry points; SampleWindows invokes neither, and no repository in the inventory invokes either. `build` is the maintainer's -- decisions v3 q7, `dotnet build`-only with MSIX packaging left unsupported -- except for `-c Debug`, which that approval named no configuration for and which is argued in PR #132 because a build whose configuration nen did not state is a build nen cannot describe. `test` is ARGUED IN PR #132 AND NOT IN THAT APPROVAL: it is gated on a test project existing, and a maintainer who wants the grid back to the approved shape deletes the row. Every other row stays exactly as the sweep found it. A reader comparing this profile against the others should read those two cells as the pack's ONE concession to a stack whose whole workflow is a GUI, not as evidence that this repository builds from a command line.
- PRECONDITIONS THIS STACK MUST ASSERT AND CANNOT FIX: a `ProjectReference` that ESCAPES THE REPOSITORY to a sibling clone of another project (FixtureCore/FixtureCore.csproj:10) -- no submodule, no NuGet package, no restore step fetches it, so the solution will not load unless that repository is cloned as a sibling directory, and nen never clones one; an `<AppInstallerUri>` hardcoding an absolute path on one machine (SampleWindows.csproj:23); `<AppxPackageSigningEnabled>False</AppxPackageSigningEnabled>` (:17), unsigned packaging, and signing is exactly the thing nen never touches; and a `<PublishProfile>` naming profiles that DO NOT EXIST (:12).

---

## `expo` -- Expo

**Host:** SPLIT BY LANE, and the single `hosts` row cannot say it: `expo start` and `expo lint` run anywhere; `expo run:ios` needs macOS with Xcode and CocoaPods; `expo run:android` needs a JDK, the Android SDK and `node` on PATH for the Gradle configuration. The declaration narrows `run` to `darwin` for the iOS lane; the pack refuses to narrow it for a verb whose android half runs everywhere. `archive` is as host-locked as the platform it builds: the reference's local EAS build targets iOS and needs macOS with Xcode and CocoaPods. `ui-test` needs the Maestro CLI installed on whatever host runs it.

**Scaffold template:** `minimal` -- `app.json`, `package.json`, an `app/` route skeleton and nen/contract.json. NATIVE DIRECTORIES ARE NOT TEMPLATED; an `expo prebuild` is a printed post-step.

**Coverage report (advisory, never opened):** `apps/mobile/coverage/lcov.info` -- REPO-ROOT-RELATIVE, AND THAT IS WHY IT NAMES A LANE DIRECTORY. The coverage row writes an LCOV tracefile in the lane's OWN `coverage/` directory, and `artifacts` is resolved against the repository root, so the path recorded is the reference's lane written out in full. A single-app Expo repository whose lane is the root writes `coverage/lcov.info`; a `json-summary` reporter writes `coverage-summary.json` beside it, and nen reads either. (this profile's own `coverage` row (referenceworkspace apps/mobile/jest.config.js:17-18; nen/contract.json:80-82))

**Default deploy target (proposed only where declared nonProduction):** none recorded -- No deployment target of any kind is observed, so there is no conventional name to propose. An EAS build profile is a build configuration, not a destination. (referenceworkspace nen/contract.json:172; sourceworkspace (inventory sweep); this profile's own `deploy` row)

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | declared-only | Detection is a marker match, not a spawned command: `app.json` / `app.config.{js,ts}` carrying an `expo` key, or an `eas.json`; `ios/` AND `android/` present means the bare workflow. *(source: markers)* |
| `build` | `{pm} run build` | THE BUILD-ONLY INVOCATION, AND IT LAUNCHES NOTHING. The reference's `build` script is `expo export --platform ios --platform android --output-dir dist`: Metro bundles both native targets to Hermes bytecode in `dist/` without starting an app or a simulator. That is the distinction this row exists for -- `expo run:ios` / `expo run:android` build AND launch, and are this profile's `run` row, never this one. A native binary is `archive`'s. `{pm}` is the repository's package manager, from its own `packageManager` field. *(source: referenceworkspace nen/contract.json:17-24 -> apps/mobile/package.json:8)* |
| `test` | `{pm} exec -- jest --ci` | Jest with the `jest-expo` preset and React Native Testing Library -- the Expo-target logic layer of the `react-uzf-v1` quality baseline. The reference's jest.config.js selects `__tests__/` (screens from `app/`, which expo-router would otherwise route as pages) and `src/`, and its suite renders a real screen. `jest` is invoked through the project's own dependency, never a global install, and after `--` so `npm exec` forwards `--ci` to Jest instead of reading it as its own option (pnpm, yarn and `bun x` accept the same separator). *(source: referenceworkspace nen/contract.json:25-33; apps/mobile/package.json:11, :37, :42-43; apps/mobile/jest.config.js:3-4)* |
| `ui-test` | `maestro test .maestro` | Maestro flows under `.maestro/`, the Expo-target UI layer of the quality baseline, run against a DEV-CLIENT build (`expo-dev-client`; the flow's `appId` is the app's bundle id). PRECONDITIONS THIS ROW CANNOT SATISFY FOR ITSELF, and nen asserts rather than performs: the dev client installed on a booted simulator or emulator, and Metro serving on :8081 (this profile's `dev` row). The Maestro CLI is a host install, not a package dependency. *(source: referenceworkspace nen/contract.json:34-41; apps/mobile/package.json:13, :23; apps/mobile/.maestro/sign-in.yaml:1-10)* |
| `lint` | `expo lint` | Flat ESLint 9 with `eslint-config-expo/flat`, ignoring `dist/*`. `expo` is invoked through the project's own dependency, never a global install. *(source: sourceworkspace/package.json:12; eslint.config.js:5-9)* |
| `typecheck` | unsupported | Neither repository's declaration runs a type check. The first configures TypeScript and never runs `tsc`: no script, no workflow. The reference carries a `typecheck` script (`tsc -p tsconfig.json --noEmit`) that its root fans out to through turbo, but its nen/contract.json seats no `typecheck` row on the mobile lane, so there is no declared run to cite. The pack seats no command a reference's declaration does not run; a repository that does check its types states that command here. *(source: sourceworkspace/tsconfig.json; package.json:5-13, :53; referenceworkspace apps/mobile/package.json:14; referenceworkspace package.json:14 (root); turbo.json:16-17; nen/contract.json:16-84)* |
| `archive` | `{pm} run archive` | A LOCAL EAS BUILD. The reference's `archive` script is `eas build --local --platform ios --profile simulator --non-interactive --output dist-archive/referenceworkspace-ios-simulator.tar.gz`: a Release iOS simulator `.app` built on this machine from the `simulator` profile in `eas.json`, linked to the EAS project `app.json`'s `extra.eas.projectId` names. The pack seats the SCRIPT, not its flags, because the profile name and the output path are that repository's choices. The simulator profile needs no signing credentials; a device or store build does. PRECONDITIONS ASSERTED, NEVER PERFORMED: Xcode, CocoaPods, fastlane, a UTF-8 locale, and an EAS sign-in (`eas login` or `EXPO_TOKEN`), because a local build still checks the account. `eas-cli` is the project's own devDependency. *(source: referenceworkspace nen/contract.json:47-57 -> apps/mobile/package.json:9, :41; apps/mobile/eas.json:17-22; apps/mobile/app.json:37-41)* |
| `release` | unsupported | Nothing in the reference runs `eas submit` or fastlane. Its `eas.json` carries an empty `submit.production` block and no script submits a build; its declaration still carries `detect`'s unreplaced seat for `release`, which is not a ruling of its own. There is no observed publication step to cite. *(source: referenceworkspace apps/mobile/eas.json:27-29; apps/mobile/package.json:6-15)* |
| `dev` | `expo start` | The Metro dev server. `expo start --web` is the same verb with the web target, and is the declaration's argument to add. *(source: sourceworkspace/package.json:6, :11)* |
| `run` | `expo run:{platform}` | The repository declares three forms: `expo run:ios`, `expo run:ios --device` and `expo run:android`. `{platform}` selects the lane and `--device` is the declaration's own extra argument; neither native lane is the other's default, so the pack templates rather than picks. THESE BUILD AND LAUNCH, which is why they are `run` and never `build` (the export). *(source: sourceworkspace/package.json:9, :10, :8)* |
| `deploy` | unsupported | No deployment target of any kind in either repository: the reference's declaration names no `targets` (its `deploy` row is still `detect`'s unreplaced seat, not a ruling of its own). An EAS build profile is a build configuration, not a destination. *(source: referenceworkspace nen/contract.json:172; sourceworkspace (inventory sweep))* |
| `coverage` | `{pm} exec -- jest --ci --coverage` | The same Jest run as `test`, instrumented. The reference's jest.config.js collects from `app/`, `src/` and `plugins/` and writes the `text`, `lcov` and `json-summary` reporters to the lane's own `coverage/` directory, which its declaration names as this row's artifact. `jest` is invoked through the project's own dependency, after the same `--` as `test`. *(source: referenceworkspace nen/contract.json:71-83; apps/mobile/package.json:12; apps/mobile/jest.config.js:11-18)* |
| `tools` | `corepack enable` then `corepack prepare {packageManager} --activate` | THE JS LANE ONLY, and it is the same one install nen performs anywhere: `{packageManager}` comes from the DECLARATION'S own `packageManager` pin, never from this pack. Everything else here is verify-only, and this row is the clearest case in the inventory for a per-lane toolchain. Node -- verify-only. Expo CLI -- installer `npx`, which installs NOTHING GLOBALLY: `expo` is invoked through the project's own dependency, and Expo itself warns against a global install; the row exists to say so rather than leave a reader guessing. iOS lane -- Xcode, simulator runtimes and CocoaPods, all verify-only, exactly as the xcode-ios profile. Android lane -- a JDK and Android SDK components as the gradle-android profile, PLUS `node` on PATH for a Gradle SYNC, which is a verify-only probe most readers would not expect. *(source: sourceworkspace/package.json; start-ios.sh:5, :12; android/build.gradle:16-19)* |
| `warmup` | delegates to `build`, `test` | The git steps are stack-independent and run regardless. The verification half delegates to this profile's own `build` and `test` rows, both of which carry a command -- and `build` is the export, which launches nothing, so verifying a warm tree never starts an app. *(source: this profile's own build and test rows)* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `darwin`, `linux`, `win32` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `app.json` | `expo` | the manifest, identified by its `expo` key -- `app.json` alone is far too common a filename to be a marker. |
| `app.config.js` | `expo` | or `app.config.ts`: the dynamic manifest, same key. |
| `eas.json` |  | identifies an Expo project on its own: the EAS build-profile file, which the reference's `archive` row reads (referenceworkspace apps/mobile/eas.json:6-26). |
| `ios` |  | `ios/` AND `android/` both present means the BARE workflow -- prebuild output is committed, and the native lanes are real. |
| `android` |  | the other half of the same conjunction, and it is a marker for the same reason: `android/` beside `ios/` is what makes the workflow BARE. Stated as its own row because the rule is an AND, and a table that names only one of the two directories reads as if either alone were enough. |

### Cross-checks for `build`

`build` is the export, never the launch: proposed only where the lane's package.json spells `expo export`. Any ONE of the following matching in the lane's tree is the evidence; without it the row is withheld with this reason.

| pattern | must contain | why |
| --- | --- | --- |
| `package.json` | `expo export` | THE BUILD-ONLY COMMAND, SPELLED IN THE LANE'S OWN MANIFEST. `{pm} run build` runs whatever the `build` script says, and a script saying `expo run:ios` builds AND launches -- the `run` row's work, under this row's build-only reason. The reference's script is `expo export` (referenceworkspace apps/mobile/package.json:8), so a lane whose manifest never spells that command does not get this row's reason quoted at it. |

### Toolchain minimums (advisory)

What nen has been *tested* against, never what it installs: the pin an install would use is the target repository's own, and this column can never contribute one. **Pin read from** names the file `nen shu detect` reads a *target* repository's own version out of -- where a tree states one, that version is proposed and nothing else; where it does not, the entry is withheld with the reason rather than invented. **Host tool** is the one flag that widens what `detect` proposes: the program this entry probes for is the stack's own driver, supplied by the host, so a row naming it is confirmed by this entry instead of by a `package.json` its ecosystem does not have.

| tool | pack minimum | probe | version from | installer | pin read from | host tool | why / source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `expo-cli` | presence only | `expo --version` | `first-semver-on-stdout` | `npx` | -- | no | NOTHING TO INSTALL GLOBALLY. `expo` is invoked through the project's own dependency, and Expo itself warns against a global install; this entry exists to state that rather than leave a reader to discover it. The observed project is Expo SDK 53 with expo-router 5 on React Native 0.79.5, and the CLI version travels with the project, so the pack states no host minimum. *(source: sourceworkspace/package.json (Expo SDK 53 / expo-router 5 / RN 0.79.5))* |
| `node` | presence only | `node --version` | `first-semver-on-stdout` | `verify-only` | -- | no | The repository pins no `engines` range, so the pack states presence only. Node is verify-only here for the same reason it is everywhere: a Node install is a system-wide decision with five common answers. The Android lane additionally needs it ON PATH for the Gradle sync. *(source: sourceworkspace/package.json (no `engines`); android/build.gradle:16-19)* |

### Notes

- Expo's selected native platform reuses that platform's device declaration: the xcode-ios JSON extractor for an iOS target and the gradle-android text extractor for an Android target. Expo contributes no third discovery schema and nen chooses neither platform.
- PRECONDITIONS ASSERTED, NEVER PERFORMED: `pod install` for the iOS lane; a JDK plus the Android SDK AND `node` on PATH for the Gradle lane; and a booted simulator. The repository's own helper hardcodes booting an `iPhone 16 Pro` (sourceworkspace/start-ios.sh:5, :12) -- nen asserts a simulator exists and never boots one.
- The native lanes' toolchains are the xcode-ios and gradle-android profiles' rows, not copies of them. Duplicating those entries here would create two places to fix the same fact.

---

## `gatsby` -- Gatsby

**Host:** any host with Node >= 18 (CI pins 20). `archive` AND `deploy` additionally need a LOCALLY INSTALLED Chrome/Chromium/Edge -- the PDF builder deliberately avoids puppeteer and probes for an installed browser binary (anonymoussite/scripts/build-resume-pdf.mjs:38-44), which is exactly why that step is not in CI. That is a tool constraint, not a platform one, so it is a toolchain row rather than a narrower `hosts` entry.

**Scaffold template:** `full` -- a static-site skeleton a template can carry end to end.

**Coverage report (advisory, never opened):** `coverage/lcov.info` -- Recommended root-lane LCOV location for the adopted Jest coverage recipe. Advisory only: execution reads only the consumer declaration artifacts, never this profile default. (https://www.gatsbyjs.com/docs/how-to/testing/unit-testing/; https://www.gatsbyjs.com/docs/how-to/testing/testing-react-components/; fixtures/gatsby-jest (pinned Gatsby 5/React 18/Jest 29 proof))

**Default deploy target (proposed only where declared nonProduction):** none recorded -- The one observed deploy publishes the live site to the `gh-pages` branch -- a production destination, which a default must never name. No non-production destination is observed. (this profile's own `deploy` row (anonymoussite/package.json:14))

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | declared-only | Detection is a marker match, not a spawned command: `gatsby-config.{js,ts}`. *(source: markers)* |
| `build` | `gatsby build` | The repository's own build script. Its CI profile differs by one flag: `npx gatsby build --prefix-paths` when `PREFIX_PATHS=true`, else `npx gatsby build` -- a profile the declaration states, not a second row here. *(source: anonymoussite/package.json:11 (ci profile: .github/workflows/deploy.yml:36-37))* |
| `test` | `node node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --json --outputFile=jest-results.json` | Recommended adoption recipe, not an observed anonymoussite command. Requires repository-local Jest 29+, babel-jest, babel-preset-gatsby, React Testing Library, jest-environment-jsdom and the fixture-backed jest.config.cjs/preprocessor/setup/mocks. Executes the local pinned Jest entrypoint without npx or implicit installation. Consumer declarations remain the sole execution authority. *(source: https://www.gatsbyjs.com/docs/how-to/testing/unit-testing/; https://www.gatsbyjs.com/docs/how-to/testing/testing-react-components/; fixtures/gatsby-jest (pinned Gatsby 5/React 18/Jest 29 proof))* |
| `ui-test` | unsupported | No UI or E2E runner of any kind. *(source: anonymoussite (inventory sweep))* |
| `lint` | unsupported | NO LINTER OF ANY KIND EXISTS IN THIS REPOSITORY. *(source: anonymoussite (inventory sweep))* |
| `typecheck` | unsupported | No TypeScript anywhere in the repository: no tsconfig.json, no `typescript` dependency, no checker of any kind. *(source: anonymoussite (inventory sweep))* |
| `archive` | `node {archiveScript}` | The one archive in the inventory that produces a real artifact: a PDF. Cited verbatim as `node scripts/build-resume-pdf.mjs` (`npm run resume:pdf`); `{archiveScript}` is templated because the script path is that repository's, not this stack's. It deliberately avoids puppeteer and PROBES for an installed browser binary, which is why this step is not in CI. *(source: anonymoussite/package.json:15; scripts/build-resume-pdf.mjs:38-44)* |
| `release` | unsupported | No release lane of any kind. *(source: anonymoussite (inventory sweep))* |
| `dev` | `gatsby develop` | Scripts `develop` and `start` are the same command; the repository's launch configuration adds a port (`npx gatsby develop -p 8000`), which is the declaration's argument to add. *(source: anonymoussite/package.json:9, :10)* |
| `run` | `gatsby serve` | Serves the PRODUCTION build on port 9000, so it requires a prior `build` exactly as every other `run` row in this pack does. *(source: anonymoussite/package.json:12)* |
| `deploy` | `node {archiveScript}` then `gh-pages -d public -b gh-pages --dotfiles` | Cited verbatim as `npm run resume:pdf && gh-pages -d public -b gh-pages --dotfiles`: the first half IS this profile's own `archive` row, which is why it is spelled the same way here. `public` is Gatsby's own output directory and the branch name is the host's convention, so both are carried literally. THE CI PROFILE HAS NO COMMAND AT ALL -- the site is uploaded by one action and published by another (`.github/workflows/deploy.yml:41-43`, `:53`), which is a deploy with no command line for nen to run. *(source: anonymoussite/package.json:14 (ci profile: .github/workflows/deploy.yml:41-43, :53))* |
| `coverage` | `node node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --coverage --coverageReporters=lcov --coverageDirectory=coverage` | The same adopted Jest suite writes LCOV readable by nen shu coverage. collectCoverageFrom must name the consumer source set, including untested files. Missing reports refuse; threshold.met and touched-file ladder bands report unmet policy without inventing verification or changing runner exit semantics. *(source: https://www.gatsbyjs.com/docs/how-to/testing/unit-testing/; https://www.gatsbyjs.com/docs/how-to/testing/testing-react-components/; fixtures/gatsby-jest (pinned Gatsby 5/React 18/Jest 29 proof))* |
| `tools` | declared-only | All verify-only. Node -- verify-only, >= 18, CI pins 20. npm -- the repository uses npm rather than pnpm and ships NO `packageManager` field, so there is no corepack pin to activate: this is the one JS repository in the inventory where nen's single installable class does not apply. A local browser -- verify-only, and the most interesting row in the stack: `archive` and `deploy` need an installed Chrome/Chromium/Edge, which the PDF builder probes for BY PATH rather than downloading. nen probes the same way and reports; installing a browser is not something a build CLI does. *(source: anonymoussite/package.json; scripts/build-resume-pdf.mjs:38-44)* |
| `warmup` | delegates to `build` | Git steps are stack-independent; build verification delegates to build. Optional test uses the adopted Jest declaration where present, otherwise reports declared unsupported. *(source: this profile build/test rows; consumer declaration decides adoption)* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `darwin`, `linux`, `win32` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `gatsby-config.js` |  | or `gatsby-config.ts`. The config file is the whole marker: Gatsby has no ambiguity to resolve. |
| `gatsby-config.ts` |  | the TypeScript spelling. |

### Cross-checks for `test`, `coverage`

Adopt the documented Gatsby/Jest configuration: this lane has no jest.config.cjs; no test or coverage command is inferred. Any ONE of the following matching in the lane's tree is the evidence; without it the row is withheld with this reason.

| pattern | must contain | why |
| --- | --- | --- |
| `./jest.config.cjs` |  | Required adoption configuration from the documented Gatsby/Jest fixture. |

### Cross-checks for `test`, `coverage`

Adopt the documented Gatsby/Jest configuration: this lane has no jest-preprocess.cjs; no test or coverage command is inferred. Any ONE of the following matching in the lane's tree is the evidence; without it the row is withheld with this reason.

| pattern | must contain | why |
| --- | --- | --- |
| `./jest-preprocess.cjs` |  | Required adoption configuration from the documented Gatsby/Jest fixture. |

### Cross-checks for `test`, `coverage`

Adopt the documented Gatsby/Jest configuration: this lane has no setup-test-env.cjs; no test or coverage command is inferred. Any ONE of the following matching in the lane's tree is the evidence; without it the row is withheld with this reason.

| pattern | must contain | why |
| --- | --- | --- |
| `./setup-test-env.cjs` |  | Required adoption configuration from the documented Gatsby/Jest fixture. |

### Cross-checks for `test`, `coverage`

Adopt the documented Gatsby/Jest dependencies: this lane's package.json declares no "jest" dependency, so node_modules/jest/bin/jest.js would not exist; no test or coverage command is inferred. Any ONE of the following matching in the lane's tree is the evidence; without it the row is withheld with this reason.

| pattern | must contain | why |
| --- | --- | --- |
| `package.json` | `"jest"` | The recipe runs the repository-local node_modules/jest/bin/jest.js, so the lane's own manifest must declare Jest as a dependency. |

### Cross-checks for `test`, `coverage`

Adopt the documented Gatsby/Jest dependencies: this lane's package.json declares no "babel-preset-gatsby" dependency, which the recipe's preprocessor needs; no test or coverage command is inferred. Any ONE of the following matching in the lane's tree is the evidence; without it the row is withheld with this reason.

| pattern | must contain | why |
| --- | --- | --- |
| `package.json` | `"babel-preset-gatsby"` | The fixture's jest-preprocess.cjs transforms sources with babel-preset-gatsby, so the lane's own manifest must declare it. |

### Toolchain minimums (advisory)

What nen has been *tested* against, never what it installs: the pin an install would use is the target repository's own, and this column can never contribute one. **Pin read from** names the file `nen shu detect` reads a *target* repository's own version out of -- where a tree states one, that version is proposed and nothing else; where it does not, the entry is withheld with the reason rather than invented. **Host tool** is the one flag that widens what `detect` proposes: the program this entry probes for is the stack's own driver, supplied by the host, so a row naming it is confirmed by this entry instead of by a `package.json` its ecosystem does not have.

| tool | pack minimum | probe | version from | installer | pin read from | host tool | why / source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `browser` | presence only | `{browserPath}` | `path-exists` | `verify-only` | -- | no | `archive` and `deploy` need a locally installed Chrome, Chromium or Edge. The repository's PDF builder deliberately avoids puppeteer and probes for the binary BY PATH; nen probes the same way, reports, and never installs a browser. No version is pinned, so the probe is a presence check. *(source: anonymoussite/scripts/build-resume-pdf.mjs:38-44)* |
| `node` | `18.0.0` | `node --version` | `first-semver-on-stdout` | `verify-only` | -- | **yes** | The repository's floor is Node 18; its CI pins 20. Verify-only for the same reason as every other JS lane: a Node install is a system-wide decision nen does not make. The host Node runtime also executes the repository-local pinned Jest entrypoint after explicit adoption; no global Jest is required. *(source: anonymoussite/package.json; .github/workflows/deploy.yml)* |
| `npm` | presence only | `npm --version` | `first-semver-on-stdout` | `verify-only` | -- | no | THE ONE JS REPOSITORY WHERE COREPACK DOES NOT APPLY: it uses npm, not pnpm, and ships no `packageManager` field, so there is no pin to activate. npm arrives with Node, which is why the entry is verify-only rather than an install. *(source: anonymoussite/package.json (no `packageManager` field))* |

### Notes

- THE SECOND `deploy` PROFILE IS THE POINT. Two of the seven repositories deploy through a mechanism that has NO COMMAND LINE AT ALL -- a Pages action here, a hosting provider's git integration in the nextjs profile. `unsupported` with a sentence, or a declared-only row, is the only honest rendering, and the schema has to be able to say it.
- Jest/RTL recommendation is an adoption recipe supported by the official Gatsby testing guides and fixtures/gatsby-jest, not a claim that anonymoussite already has tests. Install the fixture-listed compatible dev dependencies and copy/adapt its config/source selection before replacing seats. No browser E2E ui-test runner is implied.

---

## `gradle-android` -- Gradle / Android

**Host:** any -- Gradle, the JDK and the Android SDK are all cross-platform, and the repository says so itself: "The Gradle toolchain is platform-agnostic" (SampleDesktop/.github/workflows/build-test.yml:171-173). CI routes to a self-hosted Mac for BILLING, not because macOS is required.

**Scaffold template:** `minimal` -- wrapper, `settings.gradle.kts`, one module, nen/contract.json.

**Coverage report (advisory, never opened):** none recorded -- No coverage plugin is declared -- neither JaCoCo nor Kover is applied -- so there is no report and no path to record. With a plugin applied the location is the plugin's own (a JaCoCo report task writes under the module's `build/reports` tree, and its XML output is off by default), and the declaration states it: this repository's checklist already names a `jacocoTestReport` task that does not exist on a clean checkout, and recording a plausible path here would repeat that mistake in nen's own voice. (this profile's own `coverage` row (SampleDesktop/build.gradle.kts:2-15, app/build.gradle.kts:4-13))

**Default deploy target (proposed only where declared nonProduction):** none recorded -- No canonical non-production destination is observed: no repository in the inventory publishes to a Play testing track or to Firebase App Distribution, and those two are rival conventions rather than one, so the pack names neither. (SampleDesktop (inventory sweep); this profile's own `deploy` row)

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | declared-only | Detection is a marker match, not a spawned command: `gradlew` plus `settings.gradle{,.kts}`, refined by a module applying `com.android.application`. The pack proposes no command because there is none to propose. *(source: markers)* |
| `build` | `{gw} assembleDebug --stacktrace` | The repository's own CI build step, verbatim. `{gw}` is the one host-conditional substitution in this pack: `./gradlew` on POSIX, `gradlew.bat` on Windows. *(source: SampleDesktop/.github/workflows/build-test.yml:97)* |
| `test` | `{gw} verifyPaparazziDebug {unitTestTask} --stacktrace` | THE TASK MUST BE `verifyPaparazziDebug`, NEVER `testDebugUnitTest` (KN-IS-#182): under plain `testDebugUnitTest` a snapshot test renders and discards, so replacing a golden with a completely different image still reports PASSED. The cited command is `{gw} verifyPaparazziDebug :FixtureCore:test --stacktrace`; `{unitTestTask}` is the repository's own JVM unit-test task (SampleDesktop: `:FixtureCore:test`), templated here because the module name is that repository's, not this stack's. *(source: SampleDesktop/.github/workflows/build-test.yml:100 (the why: :51-58). GATED by this profile's `crossChecks`: the observed command runs the Paparazzi plugin's own task, so the row is proposed only where a module of the target lane actually applies that plugin (argued in PR #134, closes #128))* |
| `ui-test` | `{gw} verifyPaparazziDebug` | Screenshot verification is this stack's UI test, and it is the same task the `test` row runs. RECORDING baselines is a different, deliberately separate command the declaration states if it wants it: `{gw} recordPaparazziDebug`. INSTRUMENTED UI tests are unsupported here: `app/src/androidTest/` sources, a `testInstrumentationRunner` (app/build.gradle.kts:48) and Espresso / Compose-UI-test dependencies (:216-219) all exist, and no `connectedAndroidTest` invocation exists anywhere. *(source: SampleDesktop/.claude/rules/14-ui-screenshots.md:112-113 (record: :109). GATED by this profile's `crossChecks` for the same reason the `test` row is, and it is the row the gap was found on (argued in PR #134, closes #128))* |
| `lint` | `{gw} :app:lintDebug --stacktrace` | The repository's own lint workflow step, verbatim. `:app` is the Android convention for the application module, not a product name, so it is carried literally. *(source: SampleDesktop/.github/workflows/lint.yml:79)* |
| `typecheck` | unsupported | The Kotlin compiler IS the type check, inside `build`'s own task graph; the repository runs no separate checking step and the stack has none. *(source: SampleDesktop/.github/workflows/ (inventory sweep))* |
| `archive` | unsupported | A `release` buildType is declared with NO signingConfig, and no `assembleRelease` / `bundleRelease` is invoked anywhere. An archive nen proposed would be an unsigned artifact nobody asked for. *(source: SampleDesktop/app/build.gradle.kts:44-49)* |
| `release` | unsupported | No release lane of any kind in the inventory. *(source: the seven-repository inventory)* |
| `dev` | unsupported | No `installDebug`, no `run`. sourceworkspace's Android lane is driven from the `expo` profile instead. *(source: SampleDesktop (inventory sweep))* |
| `run` | unsupported | A release install to a device is a DEPLOY, not a local run, and no such invocation exists here either. *(source: SampleDesktop (inventory sweep))* |
| `deploy` | unsupported | No Play publishing, no Firebase App Distribution, no `publish`. *(source: SampleDesktop (inventory sweep))* |
| `coverage` | unsupported | No coverage plugin is declared, checked directly: neither JaCoCo nor Kover is applied anywhere. The root plugins block names the Android application plugin, Kotlin JVM / serialization / compose, KSP, Hilt and Paparazzi -- never `jacoco` or `kover`; the app module agrees; the version catalogue names neither. THE REPOSITORY'S OWN CHECKLIST DISAGREES WITH ITS OWN BUILD FILES: it documents `./gradlew jacocoTestReport`, a task that does not exist on a clean checkout. *(source: SampleDesktop/build.gradle.kts:2-15, app/build.gradle.kts:4-13, gradle/libs.versions.toml (checklist: .claude/rules/12-session-completion-checklist.md:33-35))* |
| `tools` | declared-only | One installable class, three verify-only. Gradle -- installer `wrapper`, which installs NOTHING: `{gw}` resolves the repository's own wrapper, and a repo without one is a finding rather than an install. JDK -- verify-only, because SampleDesktop needs TWO JDKs at once, Temurin 17 and 21, "21 last so it's the default JAVA_HOME (Gradle daemon), 17 present so toolchain(17) resolves"; an installer that got that ordering wrong would break the Gradle daemon in a way that looks like a compiler bug. Android SDK COMPONENTS -- installer `sdkmanager`, components only, into an SDK root that already exists; nen never installs the SDK root and never runs `sdkmanager --licenses`, which is an acceptance a human gives, and an absent `ANDROID_HOME` degrades the row to verify-only. `node` on PATH (sourceworkspace's Android lane only) -- verify-only, needed by the Gradle SYNC, not just the JS bundle. *(source: wrapper: the repository; JDK/SDK: probes (SampleDesktop/.github/actions/setup-kro/action.yml:12-23))* |
| `warmup` | delegates to `build`, `test` | The git steps are stack-independent and run regardless. The verification half delegates to this profile's own `build` and `test` rows, both of which carry a command. *(source: this profile's own build and test rows)* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `darwin`, `linux`, `win32` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `gradlew` |  | the repository's own wrapper. `{gw}` resolves to it -- `./gradlew` on POSIX, `gradlew.bat` on Windows -- and a lane without one is a finding, not an install. |
| `settings.gradle{,.kts}` |  | the lane's own settings file, in either spelling. Present with the wrapper, this is a Gradle build; it is not yet an Android one. Its `include(...)` lines are also the ONLY place the module names in this stack's `test` row can honestly come from -- they are that repository's words, not this stack's. |
| `*/build.gradle{,.kts}` | `com.android.application` | the refinement that makes it THIS stack rather than a plain JVM build: a module applying the Android application plugin. Both spellings of the build file are named because both are observed -- SampleDesktop's modules are Kotlin script (app/build.gradle.kts:4-13) and sourceworkspace's Android lane is Groovy (android/build.gradle:16-19). |

### Cross-checks for `test`

`verifyPaparazziDebug` IS THE PAPARAZZI PLUGIN'S OWN TASK, and this row's entire argument -- that a unit-test run must be the snapshot-VERIFYING one -- is an argument about the repository the command was read from, which applies that plugin. A lane that does not apply it has no such task: the row fails on its first run with `Task 'verifyPaparazziDebug' not found in root project`, inside a declaration a maintainer may never have read, because `scaffold init --accept-detected` stores what detect proposed. The markers that identify this stack confirm a WRAPPER, a settings file and the Android APPLICATION plugin, and say nothing about this one -- so the gate is a second question, about a second file, and it is asked here rather than assumed. The evidence is a plugin **application** rather than a word in a file, so the reading is the one described below: three-valued, comments stripped, and an alias followed through the catalogue. The pattern and literal is:

| pattern | must contain | why |
| --- | --- | --- |
| `*/build.gradle{,.kts}` | `app.cash.paparazzi` | THE PLUGIN'S OWN ID, IN A MODULE'S BUILD FILE. Three of the four ways a build script applies it spell the id verbatim -- `id("app.cash.paparazzi")` in Kotlin script, `id 'app.cash.paparazzi'` in Groovy and the legacy `apply plugin: 'app.cash.paparazzi'` -- so ONE literal reads all three, and the fourth is an `alias(...)` resolved through the catalogue this rule's `plugin` block names. The `*/` prefix is the same statement this profile's third marker makes for the other plugin: a ROOT `plugins` block naming this one `apply false` declares its version FOR the modules and applies it nowhere, and a task no module's plugin creates is a task the build does not have. |

| comment syntax | alias catalogue | build logic nen does not read | why |
| --- | --- | --- | --- |
| `script` | `gradle/*.versions.toml` | `buildSrc`, `build-logic` | WHAT COUNTS AS APPLIED, AND WHAT COUNTS AS NEITHER. Four spellings are accepted and they are the four an Android build actually uses: `id("app.cash.paparazzi")`, `id 'app.cash.paparazzi'`, `apply plugin: 'app.cash.paparazzi'`, and `alias(libs.plugins.paparazzi)` -- whose id is not in the build file AT ALL. It is in `gradle/libs.versions.toml`, as `paparazzi = { id = "app.cash.paparazzi", ... }`, and it is followed in the catalogue the accessor NAMES: `libs.` addresses `gradle/libs.versions.toml`, `testLibs.` addresses a different file, and the whole key is matched rather than its tail, so `libs.plugins.compose.paparazzi` is the `compose-paparazzi` entry or it is nothing. THE ID MUST BE APPLIED AND NOT MERELY MENTIONED: `testImplementation("app.cash.paparazzi:paparazzi-annotations:...")` is a DEPENDENCY on this plugin's artifacts and applies nothing, so what is looked for is the quoted argument of an application and never the id as a substring. EVERY SPELLING IS READ WITH COMMENTS STRIPPED: a `// id("app.cash.paparazzi")` is a line somebody wrote to switch the plugin OFF, and reading it as evidence proposes a task the build no longer creates. AND ONLY IN A MODULE THIS BUILD CONFIGURES -- the modules the lane's own settings file `include(...)`s -- because a directory Gradle never configures creates no task, whatever its build file applies. THE ANSWER IS THREE-VALUED. A module applying a plugin nen cannot resolve to an id (an `alias(...)` no catalogue answers, an `apply(...)`, an `apply from:`), a ROOT build file that configures its modules from the top (`subprojects {`, `allprojects {`), and a lane compiling its own build logic in `buildSrc/` or `build-logic/` all MAY be applying this plugin without saying so anywhere nen can read. That is neither evidence nor absence: the row is withheld either way, and the reason says WHICH of the two it was, because a maintainer fixes them differently. |

**Withheld with a seat, never dropped**, and the seat says what to write instead: THE HONEST ROW FOR A LANE WITHOUT THIS PLUGIN IS THE PLAIN JVM ONE -- `{gw} :<module>:test`, naming the module this repository runs its unit tests in, which is the same value `{unitTestTask}` fills into the gated row with the snapshot half dropped. It is NOT `testDebugUnitTest`: this row's own `why` records why that task must never be proposed for a repository that HAS Paparazzi, and it is not the replacement for one that has not -- it is the Android unit-test task, a different thing again, and a lane that wants it states it deliberately rather than inheriting it from a seat.

### Cross-checks for `ui-test`

THE ROW IS THE SAME TASK AS `test`'S, so it is exactly as conditional: `{gw} verifyPaparazziDebug` on a lane with no Paparazzi plugin is `Task 'verifyPaparazziDebug' not found in root project` -- a UI-test row that has never once run. It is worth saying plainly that this is the row the bug was FOUND on: a `gradle-android` lane whose wrapper nen could answer got this command proposed on the strength of the wrapper alone, and a wrapper says nothing whatever about which plugins a build applies. The evidence is a plugin **application** rather than a word in a file, so the reading is the one described below: three-valued, comments stripped, and an alias followed through the catalogue. The pattern and literal is:

| pattern | must contain | why |
| --- | --- | --- |
| `*/build.gradle{,.kts}` | `app.cash.paparazzi` | THE SAME EVIDENCE THE `test` GATE ASKS FOR, and it is stated twice on purpose: the two rows run the same task and are withheld for the same missing plugin, but what a maintainer should write INSTEAD differs completely between them, and a single rule could carry only one of the two answers. Read exactly as the `test` entry's marker is -- one literal for the three verbatim spellings, the `*/` prefix for the module rather than the root. |

| comment syntax | alias catalogue | build logic nen does not read | why |
| --- | --- | --- | --- |
| `script` | `gradle/*.versions.toml` | `buildSrc`, `build-logic` | FOUR SPELLINGS COUNT AS APPLIED, and they are the four an Android build uses: `id("app.cash.paparazzi")`, `id 'app.cash.paparazzi'`, `apply plugin: 'app.cash.paparazzi'`, and `alias(libs.plugins.paparazzi)` -- whose id is not in the build file at all but in `gradle/libs.versions.toml`, followed in the catalogue the accessor's own first segment names and matched on the whole key rather than on its tail. The id has to be the ARGUMENT OF AN APPLICATION: a `testImplementation("app.cash.paparazzi:paparazzi-annotations:...")` mentions this plugin and applies nothing, and a reader that took the mention proposed the same broken row one indirection further in. All four are read with COMMENTS STRIPPED -- a `// id("app.cash.paparazzi")` is a line somebody wrote to switch the plugin off -- and only in the modules the lane's own settings file includes, because a module the build never configures has no tasks. And the answer is THREE-VALUED: a module applying a plugin nen cannot resolve to an id, a root build file applying plugins to its modules from the top, or a lane compiling its own build logic in `buildSrc/` or `build-logic/`, MAY be applying this plugin without saying so anywhere nen can read -- neither evidence nor absence, withheld either way, with the reason saying which. The reading is stated here in full rather than pointed at the `test` gate's copy of it: a reader who wants to know why `ui-test` was seated should find the whole answer in the rule that seated it. |

**Withheld with a seat, never dropped**, and the seat says what to write instead: THERE IS NO SCREENSHOT TASK TO PROPOSE IN ITS PLACE, and nen states that rather than reaching for the next Android thing: INSTRUMENTED UI tests are `unsupported` on this stack for the reason this profile's `ui-test` row already gives -- `app/src/androidTest/` sources, a `testInstrumentationRunner` and Espresso / Compose-UI-test dependencies all exist in the observed repository, and NO `connectedAndroidTest` invocation exists anywhere in it. So a lane without the screenshot plugin has no `ui-test` row this catalogue can honestly propose at all. Apply the plugin and re-run `nen shu detect`, or state the row this repository means by hand; the seat is where it goes.

### Toolchain minimums (advisory)

What nen has been *tested* against, never what it installs: the pin an install would use is the target repository's own, and this column can never contribute one. **Pin read from** names the file `nen shu detect` reads a *target* repository's own version out of -- where a tree states one, that version is proposed and nothing else; where it does not, the entry is withheld with the reason rather than invented. **Host tool** is the one flag that widens what `detect` proposes: the program this entry probes for is the stack's own driver, supplied by the host, so a row naming it is confirmed by this entry instead of by a `package.json` its ecosystem does not have.

| tool | pack minimum | probe | version from | installer | pin read from | host tool | why / source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `android-sdk` | presence only | `sdkmanager --version` | `first-semver-on-stdout` | `sdkmanager` | -- | no | COMPONENTS ONLY, into an SDK root that already exists: `sdkmanager --install "platforms;android-<n>" "build-tools;<v>"`. nen never installs the SDK root and never runs `sdkmanager --licenses`. An absent `ANDROID_HOME` degrades this to verify-only with the message. GATED BY RESIDUAL QUESTION (d) -- it ships verify-only in the first release. No repository in the inventory pins a component version, so the pack states no minimum. *(source: SampleDesktop (Android SDK required; no pinned component version in the tree))* |
| `gradle` | `9.5.1` | `{gw} --version` | `first-semver-on-stdout` | `wrapper` | -- | no | NOTHING TO INSTALL: `{gw}` resolves the repository's own wrapper, and the minimum is what the root wrapper pins. nen never installs Gradle globally. *(source: SampleDesktop root wrapper (contrast program/ at 8.7 -- see the compose-desktop profile))* |
| `jdk` | `17` | `java -version` | `first-semver-on-stderr` | `verify-only` | -- | no | SampleDesktop needs TWO JDKs at once, Temurin 17 and 21 -- "21 last so it's the default JAVA_HOME (Gradle daemon), 17 present so toolchain(17) resolves". The pack states the lower of the two as its minimum and reports both; an installer that got the ordering wrong would break the Gradle daemon in a way that looks like a compiler bug. `java -version` writes to STDERR, which is why the reader is the stderr one. *(source: SampleDesktop/.github/actions/setup-kro/action.yml:12-23)* |
| `node` | presence only | `node --version` | `first-semver-on-stdout` | `verify-only` | -- | no | sourceworkspace's Android lane needs `node` ON PATH for the Gradle SYNC, not merely for the JS bundle -- a verify-only probe most readers would not expect. No version is pinned anywhere, so the pack states presence only. *(source: sourceworkspace android/build.gradle:16-19, android/settings.gradle:4-14)* |

### Notes

- An Android launch target may declare an `adb devices` text extractor with name field 1, identifier field 1 and readiness field 2, targeting the serial exactly and accepting state `device`. The header and daemon notices are nonmatching rows; nen still executes only the consumer-declared probe.
- `{gw}` is the ONE host-conditional substitution in this pack: `./gradlew` on POSIX, `gradlew.bat` on Windows.
- A CONFLICT THIS PACK RECORDS AND REFUSES TO RESOLVE. Two sources disagree about this stack's unit-test task, and only one of them can be right: the canonical `compose-uzf-v2` handbook (zheref/bankai-handbooks, `rules/placeholders.md`) gives `./gradlew :app:testDebugUnitTest` as the ILLUSTRATIVE value of its lint/test placeholder -- an example, not a binding; since handbook set v0.6 the task itself is the consumer's own `{{LINT_SCRIPT}}` value, and a consumer that copies the example binds exactly this task -- while SampleDesktop's own CI forbids exactly that task in the sentence quoted in the `test` row's `why` (build-test.yml:51-58). The pack states the task that is OBSERVED RUNNING, cited to the line that runs it, and states the disagreement HERE rather than encoding both -- a reference that carried the forbidden task in any row, even a commented one, is a reference that will eventually be pasted. Resolve it upstream in whichever source is wrong; nen reports it and changes neither.
- TWO ROWS HERE ARE CONDITIONAL ON A PLUGIN, AND THE MARKERS CANNOT SEE IT. `test` and `ui-test` both run `verifyPaparazziDebug`, which is the Paparazzi plugin's own task; the markers that identify this stack confirm a wrapper, a settings file and the Android APPLICATION plugin, and none of the three says anything about Paparazzi. So both rows are gated by this profile's `crossChecks` and are proposed only where a MODULE THE LANE'S SETTINGS FILE INCLUDES applies that plugin -- in any of the four spellings a build script uses, comments stripped, the id read as the ARGUMENT OF AN APPLICATION rather than as a substring, with an `alias(...)` followed through the catalogue its own accessor names in the lane's `gradle/` directory. Where the plugin is absent, or where nen cannot see through a convention plugin, a `buildSrc/`, a `build-logic/` or a root that configures its modules from the top, the row is a SEAT carrying the reason AND the row this repository should write instead. This is the same rule the rest of the pack follows and the one this stack was breaking: a task the project does not contain is a warning, never a proposal.
- PRECONDITIONS ASSERTED, NEVER PERFORMED: recursive submodules -- the root settings.gradle.kts:29-30 `includeBuild`s two sibling projects from a submodule, and without it nothing resolves; the two JDKs above; and a `local.properties` carrying the project's Supabase URL and anon key (app/build.gradle.kts:16-24).

---

## `nextjs` -- Next.js

**Host:** any. Node >= 20.19 (fixture-pwa) / >= 22 (SampleWeb), with pnpm activated by corepack. `ui-test` via Playwright additionally downloads a browser (~300 MB), which is part of that verb's own two-step form and not a host install.

**Scaffold template:** `full` -- this is the stack a template can carry end to end, and the only one a CI runner can exercise on all three platforms.

**Coverage report (advisory, never opened):** `packages/core/coverage/lcov.info` -- REPO-ROOT-RELATIVE, AND THAT IS WHY IT NAMES A PACKAGE. The observed configuration writes the `text` and `lcov` reporters, so the machine-readable file this stack produces today is an LCOV tracefile in the package's OWN `coverage/` directory -- and the coverage command fans out over the workspace members that declare a `test:coverage` script, so there is one such file per member, none of them at the repository root. `artifacts` is resolved against the repository root, so a bare `coverage/lcov.info` pasted from here would be a path nothing writes: the one recorded is the first member's, written out in full, and a declaration names each member's file it wants parsed. A `json-summary` reporter would write `coverage-summary.json` beside it, and nen reads either. (this profile's own `coverage` row (fixture-pwa packages/core/package.json:19 and packages/app/package.json:22, each `vitest run --coverage` with `coverage: { provider: 'v8', reporter: ['text','lcov'] }`; fixture-pwa/Makefile:71-73). NOT apps/web: that package's own `test` script bakes coverage in and the `test-coverage` target does not reach it, which this profile's `coverage` row already records as a gap.)

**Default deploy target (proposed only where declared nonProduction):** none recorded -- Three observed deploy shapes and none is a default -- a failing stub, the host's git integration with no command line, and a documented but unimplemented production deploy. None of them names a non-production destination. (this profile's own `deploy` row (fixture-pwa/Makefile:93-96; SampleWeb/docs/Deployment.md:39-41, :65))

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | declared-only | Detection is a marker match, not a spawned command: `next.config.{js,mjs,ts}`. Workspace members become lanes, which is a shape the declaration states rather than one the pack guesses. *(source: markers)* |
| `build` | `{pm} turbo run build` | Both repositories' own build target, which fans out to each workspace's `next build`. `{pm}` is the repository's package manager, from its own `packageManager` field. *(source: fixture-pwa/Makefile:42 -> apps/web/package.json:7; SampleWeb/Makefile:36)* |
| `test` | `{pm} turbo run test` | Fans out to `vitest run --coverage` (fixture-pwa's web app) or `vitest run` (its packages, and SampleWeb). *(source: fixture-pwa/Makefile:63 and apps/web/package.json:9; SampleWeb/Makefile:49)* |
| `ui-test` | declared-only | TWO OBSERVED MEANINGS, and neither is the other's default. (a) Playwright, as TWO steps: `{pm} --filter {app} exec playwright install --with-deps chromium`, then `{pm} --filter {app} run test:e2e` (fixture-pwa/Makefile:78-79, apps/web/package.json:11). (b) A Storybook static build as the visual-evidence carrier: `{pm} --filter {app} build-storybook` (SampleWeb/Makefile:59). The declaration says which this repository means. *(source: fixture-pwa/Makefile:78-79; SampleWeb/Makefile:59)* |
| `lint` | `{pm} exec biome check .` then `{pm} turbo run lint` | TWO STEPS, IN ORDER, in both repositories: the formatter/linter pass over the whole tree first, then the per-workspace lint fan-out. Running only the second is a weaker check than either repository's own CI performs. *(source: fixture-pwa/Makefile:46-47; SampleWeb/Makefile:39-40)* |
| `typecheck` | `{pm} -r exec tsc --noEmit` | The same line in both repositories, and the one their CI runs (`make typecheck`): `tsc --noEmit` across every workspace member, recursively. It is a check apart from `build` -- `next build` type-checks only what the app imports, and the recursive form covers packages no app reaches. *(source: fixture-pwa/Makefile:54-55 (CI: .github/workflows/pr.yml:59-60); SampleWeb/Makefile:45-46 (CI: .github/workflows/ci.yml:46-47))* |
| `archive` | declared-only | fixture-pwa has none. SampleWeb's nearest is `build-storybook` writing `packages/app/storybook-static`, uploaded as a 14-day CI artifact -- that is EVIDENCE, not a shippable app, and calling it this stack's archive would be the pack deciding what an archive is. *(source: SampleWeb/Makefile:59, .github/workflows/ci.yml:56-63)* |
| `release` | unsupported | One repository says so out loud, in its own Makefile: "publish: n/a -- FixtureApp Web is a PWA, there is no package or store pipeline." *(source: fixture-pwa/Makefile:100-101)* |
| `dev` | `{pm} turbo run dev` | Fans out to `next dev`. SampleWeb narrows the same command with a filter (`{pm} turbo run dev --filter @SampleWeb/web`), which is the declaration's argument to add, not the pack's. *(source: fixture-pwa/Makefile:38; SampleWeb/Makefile:33)* |
| `run` | `next start` | The production server, and it REQUIRES A PRIOR `build`. nen states that in the refusal rather than silently building -- a verb that quietly does a different verb's work is how a caller loses track of what ran. *(source: fixture-pwa/apps/web/package.json:8; SampleWeb/apps/web/package.json:9)* |
| `deploy` | declared-only | THREE OBSERVED SHAPES, NONE A DEFAULT. (a) An explicit failing stub: `@echo "deploy: no target is wired yet." ... @exit 1` (fixture-pwa/Makefile:93-96). (b) NO COMMAND AT ALL -- the push to `main` IS the deploy, via the host's git integration (SampleWeb/Makefile:65, docs/Deployment.md:39-41). (c) Documented but unimplemented: `{pm} dlx vercel@latest deploy --prebuilt --prod --token=$VERCEL_TOKEN` (SampleWeb/docs/Deployment.md:65). *(source: fixture-pwa/Makefile:93-96; SampleWeb/Makefile:65 and docs/Deployment.md:39-41, :65)* |
| `coverage` | `{pm} --filter {package} test:coverage` | ONE TEMPLATED COMMAND, RUN ONCE PER PACKAGE -- and reading it as a single invocation is the one way to get this row wrong. Both repositories run this exact shape N times, once for each workspace package that declares a `test:coverage` script, and a declaration reproduces that as N steps (or as its own root target that fans out); the pack states the SHAPE because the package list is the repository's, not this stack's. AN EXISTING COMMAND, NOT A PROPOSAL: each invocation resolves to `vitest run --coverage` with a real `coverage: { provider: 'v8', reporter: ['text','lcov'] }` block. Cited verbatim: `{pm} --filter @fixtureapp/core test:coverage` then `{pm} --filter @fixtureapp/app test:coverage` -- two runs, one shape. GAP WORTH CARRYING: neither repository's `test-coverage` target reaches `apps/web`, whose own `test` script already bakes coverage in. *(source: fixture-pwa/Makefile:71-73 (packages/core/package.json:19, packages/app/package.json:22); SampleWeb/Makefile:51-53)* |
| `tools` | `corepack enable` then `corepack prepare {packageManager} --activate` | THE ONE INSTALL NEN PERFORMS, and the reason it is safe: corepack ships with Node, both repositories already run `corepack enable` as their own CI step (SampleWeb/.github/workflows/ci.yml:30; fixture-pwa/Makefile:33-34), and fixture-pwa/TOOLCHAIN.md:15-16 is explicit that it is the ONLY correct way here -- "Never install pnpm globally for this repo and never run `npm install` in it." `{packageManager}` COMES FROM THE DECLARATION'S OWN `packageManager` PIN, NEVER FROM THIS PACK: the pack may say what nen was tested against and may never contribute a version to an install argv. Node itself is verify-only; turbo, biome, vitest and playwright are project devDependencies installed by the project's own dependency install, which is a precondition nen asserts and never performs. *(source: fixture-pwa/package.json (`packageManager`, `engines`), TOOLCHAIN.md:15-16; SampleWeb/.github/workflows/ci.yml:30)* |
| `warmup` | delegates to `build`, `test` | The git steps are stack-independent and run regardless. The verification half delegates to this profile's own `build` and `test` rows, both of which carry a command. *(source: this profile's own build and test rows)* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `darwin`, `linux`, `win32` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `next.config.js` |  | or `next.config.mjs` / `next.config.ts`. In a monorepo the config sits in the app workspace, and workspace members become lanes. |
| `next.config.mjs` |  | the ESM spelling. |
| `next.config.ts` |  | the TypeScript spelling. |

### Toolchain minimums (advisory)

What nen has been *tested* against, never what it installs: the pin an install would use is the target repository's own, and this column can never contribute one. **Pin read from** names the file `nen shu detect` reads a *target* repository's own version out of -- where a tree states one, that version is proposed and nothing else; where it does not, the entry is withheld with the reason rather than invented. **Host tool** is the one flag that widens what `detect` proposes: the program this entry probes for is the stack's own driver, supplied by the host, so a row naming it is confirmed by this entry instead of by a `package.json` its ecosystem does not have.

| tool | pack minimum | probe | version from | installer | pin read from | host tool | why / source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `node` | `20.19.0` | `node --version` | `first-semver-on-stdout` | `verify-only` | -- | no | fixture-pwa's `engines.node` is `>=20.19.0`; SampleWeb's CI runs 22. A Node install is a system-wide decision with five common answers (nvm, fnm, asdf, a distro package, the vendor installer), and picking one is exactly the line nen does not cross: it probes and prints the pin. *(source: fixture-pwa/package.json (`engines.node`); SampleWeb CI setup step)* |
| `pnpm` | `9.15.9` | `pnpm --version` | `first-semver-on-stdout` | `corepack` | -- | no | ADVISORY ONLY: this is the version nen has been TESTED against, and it never contributes to an install argv. IT IS THE ONE VERSION THE INVENTORY STATES: fixture-pwa/package.json's `packageManager` field reads `pnpm@9.15.9`, and that is the whole evidence -- no repository in the inventory declares a `>= 9` range, an `engines.pnpm` floor, or any other pnpm version at all. An earlier draft wrote `9.0.0`, which was a floor nothing measured: rounding a measured version down to a plausible-looking major is exactly how an advisory column starts asserting things nobody checked. The pin that an `--install` would actually activate is the DECLARATION's `packageManager`, never this one. *(source: fixture-pwa/package.json (`packageManager`))* |

### Notes

- PRECONDITIONS: `corepack enable` BEFORE the cached dependency install, as its own step; a frozen-lockfile install in CI (fixture-pwa/.github/workflows/pr.yml); and an optional `cp .env.example apps/web/.env.local` (fixture-pwa/TOOLCHAIN.md:23).
- ONE EXTRA VERB THE INVENTORY EVIDENCES BUT THE PACK'S VERBS DO NOT COVER, carried here so it is not lost: `analyze` -- `{pm} turbo run analyze`, resolving to `ANALYZE=true next build` (fixture-pwa/Makefile:59, apps/web/package.json:13). `typecheck` was the other, and is now a verb of its own (zheref/nen#588). A declaration may carry any verb name it likes; the pack's verbs are the ones the matrix compares across stacks.
- ON `make`: both repositories route every verb through a Makefile and both make it authoritative -- "If a command here disagrees with something you read elsewhere, this file wins" (fixture-pwa/TOOLCHAIN.md:3-4), and CI runs the Makefile targets rather than the tools. The pack still proposes the LEAF commands, because a Makefile is a repository's own indirection and not this stack's.

---

## `prose` -- Prose / Markdown canon

**Host:** any host; the repository supplies its own lint command

**Scaffold template:** `prose` -- A single documentation lane; lint remains an explicit unsupported seat unless a command is supplied.

**Coverage report (advisory, never opened):** none recorded -- No coverage is inferred for documentation. (declared prose pack)

**Default deploy target (proposed only where declared nonProduction):** none recorded -- No deployment is inferred for documentation. (declared prose pack)

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | unsupported | The repository must declare its own detect command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `build` | unsupported | The repository must declare its own build command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `test` | unsupported | The repository must declare its own test command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `ui-test` | unsupported | The repository must declare its own ui-test command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `lint` | unsupported | The repository must declare its own lint command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `typecheck` | unsupported | The repository must declare its own typecheck command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `archive` | unsupported | The repository must declare its own archive command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `release` | unsupported | The repository must declare its own release command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `dev` | unsupported | The repository must declare its own dev command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `run` | unsupported | The repository must declare its own run command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `deploy` | unsupported | The repository must declare its own deploy command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `coverage` | unsupported | The repository must declare its own coverage command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `tools` | unsupported | The repository must declare its own tools command; the documentation pack chooses none. *(source: declared documentation pack)* |
| `warmup` | unsupported | The repository must declare its own warmup command; the documentation pack chooses none. *(source: declared documentation pack)* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `darwin`, `linux`, `win32` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `handbooks/INDEX.md` |  | A documentation index proposes this pack; confirmation remains explicit. |
| `*.md` |  | Only a top-level Markdown-only tree without a build marker qualifies. |

### Notes

- kind: process remains the caller's declaration; no repository kind is inferred.

---

## `xcode-ios` -- Xcode / iOS

**Host:** darwin only -- `xcodebuild`, `xcrun` and CocoaPods exist nowhere else. ExampleService further requires Xcode 26.5 with the iOS 26.5 simulator runtime and an `iPhone 17 Pro` device type (ExampleService/docs/ci.md:84-86).

**Scaffold template:** `minimal` -- a project skeleton plus nen/contract.json. nen never generates a `.pbxproj`.

**Coverage report (advisory, never opened):** none recorded -- The extraction step this profile proposes PRINTS its report to stdout (`xccov view --report --json <bundle>`), and nen parses a FILE -- there is still no shell in this family and therefore no redirection OPERATOR, but there is now a declared one: a lane that wants this parsed states `stdoutTo` on that step (a repo-relative path with `xccov` in its name, since the reader recognises a report by name) and names the same path under the verb's `artifacts`. nen writes the captured stdout to it itself. The `.xcresult` bundle itself is not a format nen reads. (this profile's own `coverage` row, step 2 (ExampleService/.github/workflows/tests.yml:194-209))

**Default deploy target (proposed only where declared nonProduction):** `testflight` -- TestFlight is the one non-production destination an iOS build has: an upload puts a build in App Store Connect for the maintainer and internal testers and puts nothing on any App Store listing, while external testing and App Store submission are later, human actions. ExampleService declares exactly this key, `project.targets.testflight`, its `why` stating it is non-production. PROPOSED ONLY WHERE THE REPOSITORY ALREADY DECLARES A `testflight` TARGET MARKED `"nonProduction": true` -- the name is the pack's, the destination is the repository's. (ExampleService/nen/contract.json -> project.targets.testflight (zheref/hatsu#146))

### Verbs

| verb | command | why / source |
| --- | --- | --- |
| `detect` | declared-only | Detection is a marker match over the working tree, not a spawned command: `*.xcworkspace` is preferred, else `*.xcodeproj`; a `Podfile` adds a `pod install` precondition. The pack proposes no command because there is none to propose. *(source: markers)* |
| `build` | `xcodebuild -project {project} -scheme {scheme} -destination {destination} -configuration Debug build` | The repository's own build-execution rule. Its CI profile is the `test` row's form with `build` in place of `test` (`xcodebuild -project {project} -scheme {scheme} -destination id={simUdid} -enableCodeCoverage YES -skipMacroValidation build`) -- derived from the test row, not separately observed. *(source: ExampleService/.claude/rules/13-build-execution.md:111-113)* |
| `test` | `xcodebuild -project {project} -scheme {scheme} -destination id={simUdid} -enableCodeCoverage YES -skipMacroValidation test` | CI runs this against a per-runner simulator created and booted BY UDID (`SCHEME: FixtureApp`, tests.yml:58). The local snapshot-subset form is the same command with `-destination 'platform=iOS Simulator,name=iPhone 17 Pro,OS=26.5'` and `-only-testing:{testTarget}/{name}` (ExampleService/.claude/rules/07-testing.md:194-196). From the nen release that carries zheref/nen#207 (0.21.0) that subset form is declarable once, as this row's `select` block (`each: ["-only-testing:<identifier token>"]`, plus a required `results` test summary under `.nen/focused/` that nen counts executed tests from -- nen reads no .xcresult bundle, so the focused exe is the repository's own wrapper that runs xcodebuild and writes that summary), and `nen shu test --select` passes the identifiers; the pack proposes no `select`, because the identifier grammar is the repository's. *(source: ExampleService/.github/workflows/tests.yml:194-209)* |
| `ui-test` | unsupported | UI-test TARGETS exist and are never run. ExampleService's shared scheme lists only `KroTests` in its test action; `KroUITests/` and `PreviewHostUITests/` appear in no shared scheme and no workflow. In sourceworkspace it is worse: the scheme's TestAction references `fooddiaryTests`, but `project.pbxproj` contains exactly one native target and no test target -- so `xcodebuild test` on that scheme FAILS on a clean checkout. *(source: ExampleService/FixtureApp.xcscheme:38-47; sourceworkspace ios/.../fooddiary.xcscheme:31-40 and project.pbxproj:137-160)* |
| `lint` | declared-only | Two incompatible meanings in one repository: `bash ci_scripts/lint_architecture.sh` (pure grep/find/bash, no Xcode) and `sh ci_scripts/verify_codex_guidance.sh`. SwiftLint appears nowhere in the seven repositories. No default is defensible, so the pack proposes none and the declaration says which this repository means. *(source: ExampleService/.github/workflows/lint.yml:42-43; ExampleService/Makefile:16-17)* |
| `typecheck` | unsupported | The Swift compiler IS the type check, inside `xcodebuild build`; the repository runs no separate checking step and the stack has none. *(source: ExampleService/.github/workflows/ (inventory sweep))* |
| `archive` | unsupported | No repository invokes `xcodebuild archive`. ExampleService's Archive actions are scheme CONFIGURATION pinned to `Release`, and heavy builds are delegated to Xcode Cloud, whose workflows live server-side and have no command line here. *(source: ExampleService/FixtureApp.xcscheme:92; ExampleService/README.md:97)* |
| `release` | unsupported | No fastlane, no `altool`, no `xcrun notarytool` and no App Store Connect step in any of the seven repositories. *(source: the seven-repository inventory)* |
| `dev` | unsupported | Unsupported AS A SPAWNABLE COMMAND: the documented dev loop is a GUI gesture -- open the project, select the scheme, build and run with the IDE's own shortcut. *(source: ExampleService/README.md:53-56)* |
| `run` | unsupported | Zero `xcrun simctl install` / `simctl launch` occurrences in ExampleService. *(source: ExampleService (inventory sweep))* |
| `deploy` | unsupported | Unsupported AT THE APP LEVEL. ExampleService's only deploy lane is a Supabase DATABASE MIGRATION via a reusable workflow, which is not an app deploy and must not be filed as one. *(source: ExampleService/.github/workflows/db-migrate.yml:23-26)* |
| `coverage` | `xcodebuild -project {project} -scheme {scheme} -destination id={simUdid} -enableCodeCoverage YES -skipMacroValidation -resultBundlePath {resultBundle} test` then `xcrun xccov view --report --json {resultBundle}` | DERIVED, NOT OBSERVED, and the row says so rather than reading as a found command. Step 1 is the `test` row's real `-enableCodeCoverage YES` invocation plus `-resultBundlePath`, so a report exists to read; step 2 extracts it. NO REPOSITORY RUNS THE EXTRACTION STEP: ExampleService's own coverage policy (80% on touched files) is read by hand from Xcode's Report Navigator. *(source: flag: ExampleService/.github/workflows/tests.yml:194-209; policy: ExampleService/.claude/rules/12-session-completion-checklist.md:23-33 and 07-testing.md:45-46)* |
| `tools` | declared-only | Every entry is verify-only: NOTHING IN THIS STACK CAN BE INSTALLED BY NEN. Xcode -- probe `xcodebuild -version` and `xcode-select -p`; a 10+ GB, Apple-ID-gated download with a licence agreement is not something a CLI performs on a human's behalf, so the row prints two paths (the Mac App Store, or `xcodes install <version>` if the machine already has `xcodes`). Simulator runtimes -- probe `xcrun simctl list runtimes --json`; `xcodebuild -downloadPlatform iOS` is PRINTED, never run. Device type -- ExampleService needs an `iPhone 17 Pro`; nen reports present/absent and never creates one. CocoaPods -- probe `pod --version`; its common install is `sudo gem install`, and nen never elevates. *(source: probes only; nothing installed)* |
| `warmup` | delegates to `build`, `test` | The git steps (classify, discard, fetch, branch) are stack-independent and run regardless. The verification half delegates to this profile's own `build` and `test` rows, both of which carry a command. *(source: this profile's own build and test rows)* |

### Host allowlist

| verb | platforms |
| --- | --- |
| `*` | `darwin` |

### Detection markers

| pattern | must contain | why |
| --- | --- | --- |
| `*.xcworkspace` |  | preferred when both are present: a workspace is what CocoaPods produces, and building the bare project instead is how a Pods-based build fails with missing headers. |
| `*.xcodeproj` |  | the project, when no workspace exists. |
| `Podfile` |  | adds a `pod install` PRECONDITION; on its own it does not identify the stack. |

### Toolchain minimums (advisory)

What nen has been *tested* against, never what it installs: the pin an install would use is the target repository's own, and this column can never contribute one. **Pin read from** names the file `nen shu detect` reads a *target* repository's own version out of -- where a tree states one, that version is proposed and nothing else; where it does not, the entry is withheld with the reason rather than invented. **Host tool** is the one flag that widens what `detect` proposes: the program this entry probes for is the stack's own driver, supplied by the host, so a row naming it is confirmed by this entry instead of by a `package.json` its ecosystem does not have.

| tool | pack minimum | probe | version from | installer | pin read from | host tool | why / source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `cocoapods` | presence only | `pod --version` | `first-semver-on-stdout` | `verify-only` | -- | no | sourceworkspace's iOS lane is a CocoaPods workspace, and no repository in the inventory pins a version -- so the pack states presence, not a minimum. Its common install is `sudo gem install`, and nen never elevates. *(source: sourceworkspace ios/ (Podfile); no pin in any repository)* |
| `xcode` | `26.5` | `xcodebuild -version` | `first-semver-on-stdout` | `verify-only` | -- | no | ExampleService pins Xcode 26.5 with the matching iOS 26.5 simulator runtime. nen cannot install it and does not pretend otherwise: the row prints the Mac App Store path, or `xcodes install <version>` where the machine already has `xcodes`. *(source: ExampleService/docs/ci.md:84-86)* |

### Notes

- Physical-device launch declarations can consume devicectl JSON directly with device.extract: records `result.devices`; name fallbacks `properties.state.name`, `deviceProperties.name`; identifier fallbacks `identifier`, `hardwareProperties.udid`; readiness fallbacks `properties.connection.state`, `connectionProperties.tunnelState`. The executable and argv remain the consumer's declaration.
- PRECONDITIONS THIS STACK ASSERTS AND NEVER PERFORMS (all from ExampleService): a per-runner simulator created and booted by UDID (tests.yml:99-160, including the explicit prohibition on `xcrun simctl shutdown all` at :81-98); a gitignored `FixtureApp/Config.xcconfig` written from secrets (:174-179); `defaults write com.apple.dt.Xcode IDESkipMacroFingerprintValidation -bool YES` (:186-188, and the whole of ci_scripts/ci_post_clone.sh:2); and, for sourceworkspace, `pod install` plus an Expo prebuild.
- None of those preconditions becomes a `tools --install` action. They are assertions; `shu tools` installs host toolchains only.
- A LOG-GROWTH WATCHDOG AROUND `nen shu` READS ONLY WHAT THE LOG CAN PROVE (zheref/nen#244). An xcodebuild compile runs for many minutes, and with `--heartbeat 0` and no `--stream` nen relays nothing until the step exits, so a watchdog that reads 'no new output for ~60s' as a hung `clang` (ExampleService's build canon does) fires at a healthy compile and throws its work away. Under the default heartbeat (one `nen shu: ... still running` line on stderr every 30s) log growth proves NEN is alive, never that the child is: such a watchdog no longer kills a healthy compile, but it can never catch a hung one. Only `--stream`, which relays xcodebuild's own lines live, makes growth reflect the child. To detect a wedged grandchild, declare a `stall` guard: it judges the CHILD's silence, which the heartbeat never resets.

---
