# Security

## Reporting a vulnerability

Report it privately, through GitHub: the repository's **Security** tab, then **Report a vulnerability** ([direct link](https://github.com/alexrobinett/Signforge2/security/advisories/new)). Please do not open a public issue, pull request or discussion about it.

Include what an attacker can do, the steps or a proof of concept, and the commit or version you tested. You will get an answer in the advisory. Once a fix is released, the advisory is published with credit to you, unless you ask not to be named.

## What is in scope

- The API, the CMS and the template check (`apps/`), including org isolation, auth, pairing and the device API.
- The player and the template sandbox (`packages/player`, `packages/template-sdk`).
- The screen images and their tools: the signage OS (`device/bootc`), the Pi image and kit (`device/pi`), and the signed player release channel.
- The CI workflows in `.github/workflows`.

Out of scope: a self-hosted deployment's own Cloudflare account, secrets or configuration, and findings that need physical access to a screen beyond what its setup page already offers.

## Supported versions

Fixes go to `master`, and from there to the signage OS image's `:canary` channel and the next signed player release. Older commits and images are not patched.
