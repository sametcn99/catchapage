# Contributing to Catchapage

For an existing bug or feature request, add relevant context to its issue. For a new issue, use the [issue chooser](https://github.com/sametcn99/catchapage/issues/new/choose). Report security issues privately using the [security policy](SECURITY.md).

## Set up the project

Use Bun 1.4.4 or newer. Catchapage uses a local server and Playwright Chromium.

```sh
bun install --frozen-lockfile
bun run setup
bun start
```

## Verify changes

```sh
bun run typecheck
bun run lint
bun run test
bun run test:e2e
```

If your change affects scheduling or worker recovery, also run `bun run test:native` in a signed-in user session on the affected operating system. Include the operating system and commands you used in the pull request.

For changes visible in the README gallery, run `bun run screenshots` and include the updated images. The generator uses demo data in a temporary workspace.

## Open a pull request

Explain the behavior that changed, link any issue it addresses, and include the verification results. For bugs, describe the reproduction and the expected outcome. Use synthetic URLs and capture data in fixtures.

Community discussion follows the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md).
