# Changelog

## [0.14.0](https://github.com/bydradev/gh-agent-kit/compare/v0.13.0...v0.14.0) (2026-12-30)


### Features

* accept line ranges as local review and scan context ([fbf0f83](https://github.com/bydradev/gh-agent-kit/commit/fbf0f83e52c41d296d13c5a85821beaf5a9c3db8))
* report local kit changes in update notices ([703a2e9](https://github.com/bydradev/gh-agent-kit/commit/703a2e9be79d4f16b7fbe372b6a2f4bee108add9)), refs [#232](https://github.com/bydradev/gh-agent-kit/issues/232)
* restart stalled security scans within the job budget ([f0956ab](https://github.com/bydradev/gh-agent-kit/commit/f0956ab226b9c3ff8945aa2c11bbd2c85bc3ca5d)), refs [#135](https://github.com/bydradev/gh-agent-kit/issues/135)

## [0.13.0](https://github.com/bydradev/gh-agent-kit/compare/v0.12.9...v0.13.0) (2026-12-28)


### ⚠ BREAKING CHANGES

* stop stalled network requests when a local scan is interrupted
* Run sweeps on a ref with the updated workflow. Git fetches during local scans require noninteractive credentials. Set OpenAI review and triage limits to at least 17 and 10 respectively.

### Features

* add local Codex review and scan ([c2670e7](https://github.com/bydradev/gh-agent-kit/commit/c2670e702995a13a795d86d3a3b18a86f964058d))
* add OpenAI to hosted review, security scanning and triage ([2057a25](https://github.com/bydradev/gh-agent-kit/commit/2057a25df63dd8c1b6003278f7a7053dbb6d224a))
* complete local review and scan support across providers ([7f67c08](https://github.com/bydradev/gh-agent-kit/commit/7f67c088f70075451651bc9cbdb506dd1ef4bd6c))
* unify local review and scan across providers ([69e3b7d](https://github.com/bydradev/gh-agent-kit/commit/69e3b7d4666000ae49913a0f7624713aefbae30f))
* update provider defaults for triage, review and security scanning ([69e3b7d](https://github.com/bydradev/gh-agent-kit/commit/69e3b7d4666000ae49913a0f7624713aefbae30f))


### Bug Fixes

* **opencode:** run OpenCode on the kit's own configuration alone ([6201643](https://github.com/bydradev/gh-agent-kit/commit/6201643015825eb2d987adbae8785f3c83037510))
* queue triage sweeps without model calls ([54366db](https://github.com/bydradev/gh-agent-kit/commit/54366db54165458cbc3d630464504ef4dbab7cca))
* reject insufficient OpenAI turn limits before starting a run ([54366db](https://github.com/bydradev/gh-agent-kit/commit/54366db54165458cbc3d630464504ef4dbab7cca))
* stop stalled network requests when a local scan is interrupted ([54366db](https://github.com/bydradev/gh-agent-kit/commit/54366db54165458cbc3d630464504ef4dbab7cca))

## [0.12.9](https://github.com/bydradev/gh-agent-kit/compare/v0.12.8...v0.12.9) (2026-12-16)


### Bug Fixes

* **issue-triage:** refuse to install the MCP server through a symlink ([33a65b6](https://github.com/bydradev/gh-agent-kit/commit/33a65b61f2d813448c190cc99a65295b71b5a395))
* **issue-triage:** remove the checkout's symlinks on either runner ([5de0051](https://github.com/bydradev/gh-agent-kit/commit/5de0051b2b769ed2afb9879c75a8ebb59ce818f1))

## [0.12.8](https://github.com/bydradev/gh-agent-kit/compare/v0.12.7...v0.12.8) (2026-12-16)


### Bug Fixes

* **security-scan:** count the diff's lines with the base's .gitattributes ([58ce571](https://github.com/bydradev/gh-agent-kit/commit/58ce571194f8970e6e6b3c033c8b2fa5f77b46cd))
* **security-scan:** count the local scan's diff with the base's .gitattributes ([45320a1](https://github.com/bydradev/gh-agent-kit/commit/45320a146c681a47190173c5f658ae41c00b3163))
* **security-scan:** restore the base's rules with the base's .gitattributes ([1885163](https://github.com/bydradev/gh-agent-kit/commit/188516323b3837ffd4bdb48d659214a03a9631b4))

## [0.12.7](https://github.com/bydradev/gh-agent-kit/compare/v0.12.6...v0.12.7) (2026-12-14)


### Bug Fixes

* clarify issue filing, closure and kit update evidence ([5f4154f](https://github.com/bydradev/gh-agent-kit/commit/5f4154f8a1f3c9866a88652b84c47253707a424f))

## [0.12.6](https://github.com/bydradev/gh-agent-kit/compare/v0.12.5...v0.12.6) (2026-12-14)


### Bug Fixes

* keep custom issue forms’ fields when filing by CLI or API ([895688d](https://github.com/bydradev/gh-agent-kit/commit/895688d0e0a49fb5b54810af457851bbf2bbd6ab))

## [0.12.5](https://github.com/bydradev/gh-agent-kit/compare/v0.12.4...v0.12.5) (2026-12-14)


### Bug Fixes

* direct issue forms to the repository’s security policy ([f918cca](https://github.com/bydradev/gh-agent-kit/commit/f918cca34b0cd20ce63410514d6289c6252df537))

## [0.12.4](https://github.com/bydradev/gh-agent-kit/compare/v0.12.3...v0.12.4) (2026-12-14)


### Bug Fixes

* consult the trusted security policy before directing private reports ([defc916](https://github.com/bydradev/gh-agent-kit/commit/defc916bcadcac15a1bb76fbd2e8b5dcd6f12e48))

## [0.12.3](https://github.com/bydradev/gh-agent-kit/compare/v0.12.2...v0.12.3) (2026-12-13)


### Bug Fixes

* avoid assuming a private reporting channel exists ([08f9b15](https://github.com/bydradev/gh-agent-kit/commit/08f9b156db84514f7c261b0422ca08480e267501))

## [0.12.2](https://github.com/bydradev/gh-agent-kit/compare/v0.12.1...v0.12.2) (2026-12-12)


### Bug Fixes

* count confirmed job timeouts toward the local scan fallback ([2e6b33e](https://github.com/bydradev/gh-agent-kit/commit/2e6b33e341a1246bfe4a625aec391b2259f56158))

## [0.12.1](https://github.com/bydradev/gh-agent-kit/compare/v0.12.0...v0.12.1) (2026-12-12)


### Bug Fixes

* clarify agent authority from issue filing to PR readiness ([232eb2f](https://github.com/bydradev/gh-agent-kit/commit/232eb2fa4bb8cc91791f588a8569451dae9e3279))

## [0.12.0](https://github.com/bydradev/gh-agent-kit/compare/v0.11.5...v0.12.0) (2026-12-12)


### Features

* re-run once a model workflow's run whose runner shut down ([#203](https://github.com/bydradev/gh-agent-kit/issues/203)) ([237934a](https://github.com/bydradev/gh-agent-kit/commit/237934ace08b08f6efe398cbdd605b23b7be2628)), closes [#184](https://github.com/bydradev/gh-agent-kit/issues/184)


### Bug Fixes

* launch the local security scan from the default branch, never the base ([#205](https://github.com/bydradev/gh-agent-kit/issues/205)) ([e3b270f](https://github.com/bydradev/gh-agent-kit/commit/e3b270f22cfbfda2d62000487a2372a1c845c4b6)), closes [#201](https://github.com/bydradev/gh-agent-kit/issues/201)


### Performance Improvements

* read the issue-link check's settings in its one job ([#202](https://github.com/bydradev/gh-agent-kit/issues/202)) ([a95ffb9](https://github.com/bydradev/gh-agent-kit/commit/a95ffb95411d48ca4a28ef4248edfce106eea06f)), closes [#194](https://github.com/bydradev/gh-agent-kit/issues/194)

## [0.11.5](https://github.com/bydradev/gh-agent-kit/compare/v0.11.4...v0.11.5) (2026-12-11)


### Bug Fixes

* give OpenCode Go 10 minutes for response headers and log cancelled scans ([#199](https://github.com/bydradev/gh-agent-kit/issues/199)) ([b6508d7](https://github.com/bydradev/gh-agent-kit/commit/b6508d797c6d3e373a567dc5bb92cbef27af8d05)), closes [#198](https://github.com/bydradev/gh-agent-kit/issues/198)

## [0.11.4](https://github.com/bydradev/gh-agent-kit/compare/v0.11.3...v0.11.4) (2026-12-09)


### Bug Fixes

* class an error by its other fields when data is no object ([#180](https://github.com/bydradev/gh-agent-kit/issues/180)) ([007a84a](https://github.com/bydradev/gh-agent-kit/commit/007a84ab11141e182099fde0b924f6d23ec2f60d))
* count scan records at the window's end and report partial reads ([#182](https://github.com/bydradev/gh-agent-kit/issues/182)) ([816cdd1](https://github.com/bydradev/gh-agent-kit/commit/816cdd1b3c7ebc5bce296ac45a2cddd49f883a84))
* count the review's time budget from the job's start ([#183](https://github.com/bydradev/gh-agent-kit/issues/183)) ([54dc417](https://github.com/bydradev/gh-agent-kit/commit/54dc4171d9c81311ff631b76c30e2738e0928d5c))
* drop the unused binding that fails a Next.js target's lint ([#190](https://github.com/bydradev/gh-agent-kit/issues/190)) ([7f2419c](https://github.com/bydradev/gh-agent-kit/commit/7f2419c2df11ff0e725ebada8c21eb9ccf9f255b))
* fail the issue link after an unclosed HTML comment ([#179](https://github.com/bydradev/gh-agent-kit/issues/179)) ([5d7c779](https://github.com/bydradev/gh-agent-kit/commit/5d7c779da8d91ea2586b0602687b5149c2bc64eb))
* replace the run state file whole and fail safe on a cut one ([d398f84](https://github.com/bydradev/gh-agent-kit/commit/d398f84ad52bc305a71d5f11fc8342e320f0516a))
* replace the run state file whole and fail safe on a cut one ([#176](https://github.com/bydradev/gh-agent-kit/issues/176)) ([d398f84](https://github.com/bydradev/gh-agent-kit/commit/d398f84ad52bc305a71d5f11fc8342e320f0516a))
* source the scan guards before the EXIT trap ([#181](https://github.com/bydradev/gh-agent-kit/issues/181)) ([0f49b81](https://github.com/bydradev/gh-agent-kit/commit/0f49b8193f1eef742ba1651c354269f33492c342))
* stop the model and say so when the runner signals a model step ([#185](https://github.com/bydradev/gh-agent-kit/issues/185)) ([25ffe9b](https://github.com/bydradev/gh-agent-kit/commit/25ffe9bebc467b0278e4179d8e9ecea7a1873c71))

## [0.11.3](https://github.com/bydradev/gh-agent-kit/compare/v0.11.2...v0.11.3) (2026-12-08)


### Bug Fixes

* escape every comment opener so an unclosed one cannot hide the reviewed lines ([779a68a](https://github.com/bydradev/gh-agent-kit/commit/779a68afe09f6ea46bd6025f9e914eb0e206dd55))
* explain in post when the base changed the command since the scan ([287227c](https://github.com/bydradev/gh-agent-kit/commit/287227c1a5cff458d5a98381e7d1700076efc70a))
* keep a finished local scan's findings when its result file cannot be written ([287227c](https://github.com/bydradev/gh-agent-kit/commit/287227c1a5cff458d5a98381e7d1700076efc70a))
* keep a finished local scan's findings when its result file cannot be written ([#174](https://github.com/bydradev/gh-agent-kit/issues/174)) ([287227c](https://github.com/bydradev/gh-agent-kit/commit/287227c1a5cff458d5a98381e7d1700076efc70a))
* keep gh's error text and local paths out of a posted scan result ([ab407dd](https://github.com/bydradev/gh-agent-kit/commit/ab407dd470d4ffa4673cee405fd74cbad9702054))
* keep the outcomes cache private and written whole ([ab407dd](https://github.com/bydradev/gh-agent-kit/commit/ab407dd470d4ffa4673cee405fd74cbad9702054))
* keep the outcomes cache private and written whole ([#175](https://github.com/bydradev/gh-agent-kit/issues/175)) ([ab407dd](https://github.com/bydradev/gh-agent-kit/commit/ab407dd470d4ffa4673cee405fd74cbad9702054))
* label a local scan eligible only where the hosted scan would run ([287227c](https://github.com/bydradev/gh-agent-kit/commit/287227c1a5cff458d5a98381e7d1700076efc70a))
* read an upper-case issue URL as a closing reference ([779a68a](https://github.com/bydradev/gh-agent-kit/commit/779a68afe09f6ea46bd6025f9e914eb0e206dd55))
* read an upper-case issue URL as a closing reference ([#173](https://github.com/bydradev/gh-agent-kit/issues/173)) ([779a68a](https://github.com/bydradev/gh-agent-kit/commit/779a68afe09f6ea46bd6025f9e914eb0e206dd55))
* route out-of-scope security findings away from public issues ([f8afa26](https://github.com/bydradev/gh-agent-kit/commit/f8afa26ed16bd9ed1e9569c32ca99135018316a8))
* route out-of-scope security findings away from public issues ([#171](https://github.com/bydradev/gh-agent-kit/issues/171)) ([f8afa26](https://github.com/bydradev/gh-agent-kit/commit/f8afa26ed16bd9ed1e9569c32ca99135018316a8))
* say outside the home folder when home holds agent instructions ([287227c](https://github.com/bydradev/gh-agent-kit/commit/287227c1a5cff458d5a98381e7d1700076efc70a))
* trim a title's outer whitespace before the report check compares it ([779a68a](https://github.com/bydradev/gh-agent-kit/commit/779a68afe09f6ea46bd6025f9e914eb0e206dd55))
* wait for a scan's child processes before removing its working files ([ab407dd](https://github.com/bydradev/gh-agent-kit/commit/ab407dd470d4ffa4673cee405fd74cbad9702054))

## [0.11.2](https://github.com/bydradev/gh-agent-kit/compare/v0.11.1...v0.11.2) (2026-12-08)


### Bug Fixes

* fail at once on a used-up allowance and a not-retryable transport error ([#169](https://github.com/bydradev/gh-agent-kit/issues/169)) ([31036fe](https://github.com/bydradev/gh-agent-kit/commit/31036fe63298624e6d7428ac3234e24ffe47abd6))
* name the failures and the provider key that let the local scan stand in ([#167](https://github.com/bydradev/gh-agent-kit/issues/167)) ([5ecf91d](https://github.com/bydradev/gh-agent-kit/commit/5ecf91d0eddf5cd810241eba037eb675c31c6e78))

## [0.11.1](https://github.com/bydradev/gh-agent-kit/compare/v0.11.0...v0.11.1) (2026-12-08)


### Bug Fixes

* run the local scan's git with the repository's hooks turned off ([#164](https://github.com/bydradev/gh-agent-kit/issues/164)) ([68f1c97](https://github.com/bydradev/gh-agent-kit/commit/68f1c9763c492867c059867fbdf42291e53842f1))

## [0.11.0](https://github.com/bydradev/gh-agent-kit/compare/v0.10.0...v0.11.0) (2026-12-07)


### Features

* print security scan progress lines while the model runs ([#154](https://github.com/bydradev/gh-agent-kit/issues/154)) ([b3f9981](https://github.com/bydradev/gh-agent-kit/commit/b3f9981260c59c91ce72b3dd24adf982dd77328d))


### Bug Fixes

* skip OpenCode's plugin install so its server answers from the start ([#156](https://github.com/bydradev/gh-agent-kit/issues/156)) ([7e61486](https://github.com/bydradev/gh-agent-kit/commit/7e61486faad54549f26e6a13719568354cfe6c3c))

## [0.10.0](https://github.com/bydradev/gh-agent-kit/compare/v0.9.1...v0.10.0) (2026-12-07)


### Features

* carry a model run on after a passing provider error ([#137](https://github.com/bydradev/gh-agent-kit/issues/137)) ([2dc61bd](https://github.com/bydradev/gh-agent-kit/commit/2dc61bd6f3f39fbef405987d87f80760b64156d3))
* name the cause when a model run fails ([2dc61bd](https://github.com/bydradev/gh-agent-kit/commit/2dc61bd6f3f39fbef405987d87f80760b64156d3))
* **pr-review:** ask the OpenCode reviewer once more for a report it did not post ([#151](https://github.com/bydradev/gh-agent-kit/issues/151)) ([0c875a6](https://github.com/bydradev/gh-agent-kit/commit/0c875a647cb37375d808d42d555eb17f56740c12))
* **pr-review:** end a review the pull request changed under as superseded, not failed ([cc0ca30](https://github.com/bydradev/gh-agent-kit/commit/cc0ca302461dd5847a4a363836e39af1ed48383c))
* **pr-review:** write the report's reviewed lines in the server ([#138](https://github.com/bydradev/gh-agent-kit/issues/138)) ([cc0ca30](https://github.com/bydradev/gh-agent-kit/commit/cc0ca302461dd5847a4a363836e39af1ed48383c))
* run the security scan locally and let it stand in for a failed hosted scan ([#141](https://github.com/bydradev/gh-agent-kit/issues/141)) ([c0f7121](https://github.com/bydradev/gh-agent-kit/commit/c0f71218b0515da8138e532b618b0ee800ce0ae0))


### Bug Fixes

* read OpenCode's session export and model list from a file in the local scan ([#149](https://github.com/bydradev/gh-agent-kit/issues/149)) ([8ee9bf2](https://github.com/bydradev/gh-agent-kit/commit/8ee9bf26561ad0fdfb136e7104bddc460be1f4bc))
* treat a model error in the local scan as the hosted scan does ([#152](https://github.com/bydradev/gh-agent-kit/issues/152)) ([cdb0107](https://github.com/bydradev/gh-agent-kit/commit/cdb01073a64aadf1aed4dd7dd0424f03f457ea47))

## [0.9.1](https://github.com/bydradev/gh-agent-kit/compare/v0.9.0...v0.9.1) (2026-11-29)


### Bug Fixes

* explain bot-issue text withholding after triage questions ([#120](https://github.com/bydradev/gh-agent-kit/issues/120)) ([bb08547](https://github.com/bydradev/gh-agent-kit/commit/bb08547a4c8b3efed3c43fd05e70d0e4dd56cf8e))
* **triage:** recognize stop-and-ask rules under any heading ([#118](https://github.com/bydradev/gh-agent-kit/issues/118)) ([4305097](https://github.com/bydradev/gh-agent-kit/commit/430509761e4d31e4d9e261cbed5f26851be32bca))

## [0.9.0](https://github.com/bydradev/gh-agent-kit/compare/v0.8.0...v0.9.0) (2026-11-29)


### Features

* report repository review skill provenance ([300002e](https://github.com/bydradev/gh-agent-kit/commit/300002ea4ec691c6b92b1b448fdb5fc27ee15d40))

## [0.8.0](https://github.com/bydradev/gh-agent-kit/compare/v0.7.0...v0.8.0) (2026-11-28)


### Features

* **pr-review:** read repository review skills from the base branch ([#108](https://github.com/bydradev/gh-agent-kit/issues/108)) ([0cf50ec](https://github.com/bydradev/gh-agent-kit/commit/0cf50ec704ca012e748f5e82e0bf58d83816774b))


### Bug Fixes

* deny Claude Code's subagent, scheduling and worktree tools to the bots ([#87](https://github.com/bydradev/gh-agent-kit/issues/87)) ([4448cb9](https://github.com/bydradev/gh-agent-kit/commit/4448cb96a3d91fc2954492e9bfe67dff53374453))
* **issue-triage:** triage a github-actions[bot] issue once the operator adds needs-triage ([#99](https://github.com/bydradev/gh-agent-kit/issues/99)) ([ae7b9b3](https://github.com/bydradev/gh-agent-kit/commit/ae7b9b3c7dea736dfb8daf10a5345a4ec74231f8))
* keep the model's mentions from notifying anyone ([#91](https://github.com/bydradev/gh-agent-kit/issues/91)) ([35418e9](https://github.com/bydradev/gh-agent-kit/commit/35418e954d974cdb77109d2e836c7778dc74c11a))
* **mcp-server:** answer requests whose text holds U+2028 or U+2029 ([#101](https://github.com/bydradev/gh-agent-kit/issues/101)) ([83bed33](https://github.com/bydradev/gh-agent-kit/commit/83bed33cb31557ee0f36fbcaefdce80216559bee)), closes [#90](https://github.com/bydradev/gh-agent-kit/issues/90)
* **mcp-server:** withhold an unvouched github-actions[bot] issue's text from the other reads ([#102](https://github.com/bydradev/gh-agent-kit/issues/102)) ([72521f2](https://github.com/bydradev/gh-agent-kit/commit/72521f25ddfebc94b8902041f92cf27c3ff5784f)), closes [#100](https://github.com/bydradev/gh-agent-kit/issues/100)
* read issues and comments of this repository only ([#88](https://github.com/bydradev/gh-agent-kit/issues/88)) ([ed8ae2a](https://github.com/bydradev/gh-agent-kit/commit/ed8ae2a0ad8dbe9ed968d4cd80ae7a272a9bca5c))
* start the sweep's triage runs from a job that runs no model ([#89](https://github.com/bydradev/gh-agent-kit/issues/89)) ([98c554f](https://github.com/bydradev/gh-agent-kit/commit/98c554f84340c74610cd50cd2a670a37691c3985))

## [0.7.0](https://github.com/bydradev/gh-agent-kit/compare/v0.6.0...v0.7.0) (2026-11-20)


### Features

* shorten the installed work-tracking block ([8d5fe9b](https://github.com/bydradev/gh-agent-kit/commit/8d5fe9b23558277915d0c56161d664326aa14ab2))


### Bug Fixes

* check prior coverage before carrying a review verdict forward ([5ed1c33](https://github.com/bydradev/gh-agent-kit/commit/5ed1c33bfe3bf3c5a34a7379e597e6b9782d62cf))
* let target checkers define repository-name policy ([abe2513](https://github.com/bydradev/gh-agent-kit/commit/abe25132a0998461e800664a283d5d3daf6e4f2a))

## [0.6.0](https://github.com/bydradev/gh-agent-kit/compare/v0.5.1...v0.6.0) (2026-11-18)


### Features

* hold the bots' posts to a public repository's public-content check ([#57](https://github.com/bydradev/gh-agent-kit/issues/57)) ([1b1a92c](https://github.com/bydradev/gh-agent-kit/commit/1b1a92c34a19053bfa71df4647e296d35a5c3e33))
* hold the security scan's findings to the public-content check ([#61](https://github.com/bydradev/gh-agent-kit/issues/61)) ([9ca8032](https://github.com/bydradev/gh-agent-kit/commit/9ca803217e7d416aeeb8b61b32dff8cd51651ce5))
* hold the security scan's log text to the public-content check ([#66](https://github.com/bydradev/gh-agent-kit/issues/66)) ([6b517e7](https://github.com/bydradev/gh-agent-kit/commit/6b517e7a6627b65bbab2a2ea2df1f58ca83e2e64))

## [0.5.1](https://github.com/bydradev/gh-agent-kit/compare/v0.5.0...v0.5.1) (2026-11-17)


### Bug Fixes

* format mcp-server.mjs as targets' prettier check expects ([#53](https://github.com/bydradev/gh-agent-kit/issues/53)) ([200cac8](https://github.com/bydradev/gh-agent-kit/commit/200cac8de0e4322a2a5c54682860c6d0ebf8a850))

## [0.5.0](https://github.com/bydradev/gh-agent-kit/compare/v0.4.4...v0.5.0) (2026-11-17)


### Features

* add requested work, simpler labels and an issue-link check ([#50](https://github.com/bydradev/gh-agent-kit/issues/50)) ([3789e8a](https://github.com/bydradev/gh-agent-kit/commit/3789e8abfe0e7108f8284be7b01158744ad25512))
* install the work tracking block and add an issue-filing skill ([#49](https://github.com/bydradev/gh-agent-kit/issues/49)) ([b40ac4f](https://github.com/bydradev/gh-agent-kit/commit/b40ac4ff4dd1d4f6ed6426b4341c6caaaf3f904a))

## [0.4.4](https://github.com/bydradev/gh-agent-kit/compare/v0.4.3...v0.4.4) (2026-11-16)


### Bug Fixes

* let the opencode go carry-on outlast a capacity spell ([#43](https://github.com/bydradev/gh-agent-kit/issues/43)) ([a047bcd](https://github.com/bydradev/gh-agent-kit/commit/a047bcda430439ff788112b89bb4def625844938))

## [0.4.3](https://github.com/bydradev/gh-agent-kit/compare/v0.4.2...v0.4.3) (2026-11-16)


### Bug Fixes

* **install:** drop the chmod "--" that macOS reads as a file name ([#39](https://github.com/bydradev/gh-agent-kit/issues/39)) ([f4a9f19](https://github.com/bydradev/gh-agent-kit/commit/f4a9f193b1fbcb55f0de93276dac67397830c50b))

## [0.4.2](https://github.com/bydradev/gh-agent-kit/compare/v0.4.1...v0.4.2) (2026-11-16)


### Performance Improvements

* skip unneeded review and scan jobs from the settings job ([#37](https://github.com/bydradev/gh-agent-kit/issues/37)) ([8782273](https://github.com/bydradev/gh-agent-kit/commit/8782273bd92413ce809632c55350f42ff40a24bd))

## [0.4.1](https://github.com/bydradev/gh-agent-kit/compare/v0.4.0...v0.4.1) (2026-10-29)


### Bug Fixes

* carry OpenCode runs on after Go's capacity refusal ([#29](https://github.com/bydradev/gh-agent-kit/issues/29)) ([f806fc9](https://github.com/bydradev/gh-agent-kit/commit/f806fc9700054212bd647a1f1ce43a87746d4a86))

## [0.4.0](https://github.com/bydradev/gh-agent-kit/compare/v0.3.2...v0.4.0) (2026-10-28)


### ⚠ BREAKING CHANGES

* run the review, scan and triage in OpenCode's CLI on OpenCode Go ([#24](https://github.com/bydradev/gh-agent-kit/issues/24))

### Features

* run the review, scan and triage in OpenCode's CLI on OpenCode Go ([#24](https://github.com/bydradev/gh-agent-kit/issues/24)) ([64bcee6](https://github.com/bydradev/gh-agent-kit/commit/64bcee6fd9eefe621e754a8f7eea4330969254d7))
* shorten the Work tracking block and let agents file found work ([#21](https://github.com/bydradev/gh-agent-kit/issues/21)) ([b83e0e8](https://github.com/bydradev/gh-agent-kit/commit/b83e0e8d89b2c6f45551f3666b433658554cf630))


### Bug Fixes

* keep session links out of issue claim comments ([b83e0e8](https://github.com/bydradev/gh-agent-kit/commit/b83e0e8d89b2c6f45551f3666b433658554cf630))
* set out triage's event rules and the review's round choice case by case ([#23](https://github.com/bydradev/gh-agent-kit/issues/23)) ([da86417](https://github.com/bydradev/gh-agent-kit/commit/da864176046f0593d5fa906b873d53871b6db709))
* stop workflow commands in the Claude Code review and triage logs ([#27](https://github.com/bydradev/gh-agent-kit/issues/27)) ([d4452b9](https://github.com/bydradev/gh-agent-kit/commit/d4452b97ec3afe7de4e0a5a46600c8c433575eb3))

## [0.3.2](https://github.com/bydradev/gh-agent-kit/compare/v0.3.1...v0.3.2) (2026-10-28)


### Bug Fixes

* fail before the model starts when the Anthropic key is missing ([#17](https://github.com/bydradev/gh-agent-kit/issues/17)) ([1528267](https://github.com/bydradev/gh-agent-kit/commit/1528267333ca47e9b77df0f7dba57d5fc18d5f17))

## [0.3.1](https://github.com/bydradev/gh-agent-kit/compare/v0.3.0...v0.3.1) (2026-10-27)


### Bug Fixes

* write the triage skill's date placeholder as code ([#15](https://github.com/bydradev/gh-agent-kit/issues/15)) ([8f297f2](https://github.com/bydradev/gh-agent-kit/commit/8f297f2629f63052f1d24bfbb07ace270233cf5a))

## [0.3.0](https://github.com/bydradev/gh-agent-kit/compare/v0.2.0...v0.3.0) (2026-10-27)


### Features

* let an install keep a repository's own issue forms ([#12](https://github.com/bydradev/gh-agent-kit/issues/12)) ([cdba9ce](https://github.com/bydradev/gh-agent-kit/commit/cdba9cec3e62f752c15af5db113fd5e25f8af324))
* report each acceptance criterion with its evidence ([#13](https://github.com/bydradev/gh-agent-kit/issues/13)) ([d4b1eee](https://github.com/bydradev/gh-agent-kit/commit/d4b1eee81bc4f0e15b0cede4ec715eeb3b8bc2b0))

## [0.2.0](https://github.com/bydradev/gh-agent-kit/compare/v0.1.0...v0.2.0) (2026-10-27)


### ⚠ BREAKING CHANGES

* refuse an unknown value for a workflow switch ([#8](https://github.com/bydradev/gh-agent-kit/issues/8))

### Bug Fixes

* refuse an unknown value for a workflow switch ([#8](https://github.com/bydradev/gh-agent-kit/issues/8)) ([234848d](https://github.com/bydradev/gh-agent-kit/commit/234848d00ba18fcac67cd927cc5a4706742aaa6f))
* strip the --!&gt; comment closer from text filed in issues ([#5](https://github.com/bydradev/gh-agent-kit/issues/5)) ([59993e0](https://github.com/bydradev/gh-agent-kit/commit/59993e0135081bac0bb518e44a36b5c03a580b92))

## 0.1.0 (2026-10-27)


### Features

* initial public release ([7a949d0](https://github.com/bydradev/gh-agent-kit/commit/7a949d0e9a0da6556f520e3a6ce026df4f818eb0))
