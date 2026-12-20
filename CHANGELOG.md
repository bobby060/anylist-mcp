## [1.9.10](https://github.com/bobby060/anylist-mcp/compare/v1.9.9...v1.9.10) (2026-12-20)


### Bug Fixes

* **docker:** drop build tools from runtime image; fix CI triggers and release upload ([fa8867e](https://github.com/bobby060/anylist-mcp/commit/fa8867ee35666b43709d64e5d280d26a4a882dcb))
* **http:** harden auth logging and config; fix stale docs and examples ([0007ed2](https://github.com/bobby060/anylist-mcp/commit/0007ed2daedae4a0fe1ed5662631b57162699b3d))

## [1.9.9](https://github.com/bobby060/anylist-mcp/compare/v1.9.8...v1.9.9) (2026-12-20)


### Bug Fixes

* use ANYLIST_LIST_NAME as the default list in stdio mode ([f315e7e](https://github.com/bobby060/anylist-mcp/commit/f315e7e94b172d419a6abe4f0aa4c9741fbcd962))

## [1.9.8](https://github.com/bobby060/anylist-mcp/compare/v1.9.7...v1.9.8) (2026-12-20)


### Bug Fixes

* /setup signs in fresh in the user's own storage and closes its check ([795d653](https://github.com/bobby060/anylist-mcp/commit/795d653eeff56336f9d56b659d16a6a961362d87))
* a disconnected client signs in no more; add_item awaits its saves ([bdc2225](https://github.com/bobby060/anylist-mcp/commit/bdc222510aadcc3c0b45fc632c2bdb34d2b36583))
* check /setup credentials in a scratch directory; sync once on first connect ([948d353](https://github.com/bobby060/anylist-mcp/commit/948d3533862ec80145c258b8c32cd0f5311c05de))
* delete a user's saved tokens before saving new AnyList credentials ([9dba8a5](https://github.com/bobby060/anylist-mcp/commit/9dba8a5e3fb7ed7f28358689cafbffce6b5c9ac6))
* disconnect waits for a sign-in still running ([48a0c03](https://github.com/bobby060/anylist-mcp/commit/48a0c030561544391239f71d19e5b763912ea124))
* give each tool call its own list instead of one shared targetList ([37f3bf0](https://github.com/bobby060/anylist-mcp/commit/37f3bf09147b8d7939a2e27e7a5b5804bbf5fef5))
* keep each AnyList account's files in its own directory; share sign-in ([a39035b](https://github.com/bobby060/anylist-mcp/commit/a39035be4f1c8613f77a2f8ee49ea6313bbf3744))
* rebuild lists on each call; keep each user's AnyList files on the volume ([230784c](https://github.com/bobby060/anylist-mcp/commit/230784c94dc8006e72a5fe0054c41780e9b566bf))
* recipe, collection and meal-plan tools sign in without picking a list ([81d1204](https://github.com/bobby060/anylist-mcp/commit/81d1204a133b121ed62832f1cf5075e7486d971e))
* set an added item's store on the list it was added to ([7924c01](https://github.com/bobby060/anylist-mcp/commit/7924c013e0af6b7ceb5ba965277a370a67deeb37))
* sync only what changed with AnyList ([b0cc134](https://github.com/bobby060/anylist-mcp/commit/b0cc134c4a19bb2b4c271acaafe2aeb1bb2398a2)), closes [bobby060/anylist-js#18](https://github.com/bobby060/anylist-js/issues/18) [#19](https://github.com/bobby060/anylist-mcp/issues/19) [#20](https://github.com/bobby060/anylist-mcp/issues/20)

## [1.9.7](https://github.com/bobby060/anylist-mcp/compare/v1.9.6...v1.9.7) (2026-12-12)


### Bug Fixes

* close AnyList websocket when a session is evicted ([2482a2a](https://github.com/bobby060/anylist-mcp/commit/2482a2a10f6d68ebd2e442f0a86477d899ff0b33))

## [1.9.6](https://github.com/bobby060/anylist-mcp/compare/v1.9.5...v1.9.6) (2026-11-28)


### Bug Fixes

* describe AnyList step formatting in the recipes steps parameter ([64d2bbc](https://github.com/bobby060/anylist-mcp/commit/64d2bbc6e8eb30ff5fda94e7ed21baa4ae6a8b9a))

## [1.9.5](https://github.com/bobby060/anylist-mcp/compare/v1.9.4...v1.9.5) (2026-11-28)


### Bug Fixes

* honor a BASE_URL path prefix in redirects and form actions ([482f624](https://github.com/bobby060/anylist-mcp/commit/482f62426d6c48d38a749e889eb254b256a4518f))

## [1.9.4](https://github.com/bobby060/anylist-mcp/compare/v1.9.3...v1.9.4) (2026-11-28)


### Bug Fixes

* **http:** omit null client_secret in dynamic client registration ([93c17cf](https://github.com/bobby060/anylist-mcp/commit/93c17cf6e5829a26ad22a0d8d63dc8861f55db6b))

## [1.9.3](https://github.com/bobby060/anylist-mcp/compare/v1.9.2...v1.9.3) (2026-11-14)


### Bug Fixes

* small changes ([e1f38ce](https://github.com/bobby060/anylist-mcp/commit/e1f38ce3f9195d0ae7f1be8f82a05633439df225))

## [1.9.2](https://github.com/bobby060/anylist-mcp/compare/v1.9.1...v1.9.2) (2026-11-14)


### Bug Fixes

* **http:** always verify AnyList credentials on /setup ([df59d93](https://github.com/bobby060/anylist-mcp/commit/df59d938f6ae335e9a619af1fa89c7a1958268db))
* **http:** bind MCP sessions to the authenticating user ([23522a8](https://github.com/bobby060/anylist-mcp/commit/23522a8ac863ed1c167df623f6f7bd56f171278f))
* **http:** restrict OAuth redirect_uri and harden the container ([f5f8c28](https://github.com/bobby060/anylist-mcp/commit/f5f8c2872ce63c5f3540eab05c8b145521a044cc))

## [1.9.1](https://github.com/bobby060/anylist-mcp/compare/v1.9.0...v1.9.1) (2026-11-14)


### Bug Fixes

* force a real fetch for user-facing recipe/collection/meal-plan reads ([c09930b](https://github.com/bobby060/anylist-mcp/commit/c09930be38f6f8100509fa1336b4982409407a4e))
* load .env in the integration test runner ([ef02fec](https://github.com/bobby060/anylist-mcp/commit/ef02fec8627ebd630c678ae6cd28c7cb83726885))
* use cached getRecipeCollections() instead of reaching into raw user data ([81e673f](https://github.com/bobby060/anylist-mcp/commit/81e673fec1ce7a8a7fd46c09d62914069b770922)), closes [bobby060/anylist-js#9](https://github.com/bobby060/anylist-js/issues/9) [#11](https://github.com/bobby060/anylist-mcp/issues/11)

# [1.9.0](https://github.com/bobby060/anylist-mcp/compare/v1.8.1...v1.9.0) (2026-10-05)


### Features

* rename recipes via recipes.update new_name ([d469fe9](https://github.com/bobby060/anylist-mcp/commit/d469fe99206cb3ca7a8cda0e09178af38adb12f8))

## [1.8.1](https://github.com/bobby060/anylist-mcp/compare/v1.8.0...v1.8.1) (2026-10-05)


### Bug Fixes

* treat recipe prep/cook times as seconds ([f0b197f](https://github.com/bobby060/anylist-mcp/commit/f0b197fd022041d0ebfae31fca713fec4456fe2e))

# [1.8.0](https://github.com/bobby060/anylist-mcp/compare/v1.7.0...v1.8.0) (2026-09-07)


### Bug Fixes

* hardcoded test list is Test List not Groceries ([659c3a2](https://github.com/bobby060/anylist-mcp/commit/659c3a2b7e9425743fe93ba2844aed3ea2ca9e8b))
* remote set_item_store tool ([da67caf](https://github.com/bobby060/anylist-mcp/commit/da67cafd01c4e2e42478d243d0e60f22fb9ac76a))
* remove duplicate inputSchema keys from shopping tool ([5c1a484](https://github.com/bobby060/anylist-mcp/commit/5c1a4847aee40e7d281f5da4884b526aac088bee))
* simplify integration test to only require a Test List ([c4d3286](https://github.com/bobby060/anylist-mcp/commit/c4d3286ac1c035f03eeeab20d393f363d92bc1e3))


### Features

* add bulk add_items action to shopping tool ([f36b34d](https://github.com/bobby060/anylist-mcp/commit/f36b34de70f66ab21c581b32ece3de2b66b2c57d))
* add recipes.update and shopping.uncheck_item actions ([56884a9](https://github.com/bobby060/anylist-mcp/commit/56884a901f669f963670a7f33c4f2081724e6655))
* add recipes.update and shopping.uncheck_item actions ([866d029](https://github.com/bobby060/anylist-mcp/commit/866d029ba2379e0aac1bef743882db96e5309d55))
* add store selection ([c6649ed](https://github.com/bobby060/anylist-mcp/commit/c6649ed6aef21599ae3a690875e961ca57f6e909))

# Changelog

All notable changes to this project are documented in this file. This file is
maintained automatically by [semantic-release](https://github.com/semantic-release/semantic-release).
