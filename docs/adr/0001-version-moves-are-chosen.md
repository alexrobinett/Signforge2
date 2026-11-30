# Version moves are chosen, and registration enforces semver

No template version moves a spot on its own, not even a patch: a spot stays on the version it was made on until someone moves it (a Version move: `save_spot` with another `templateVersionId`, or Use version in the CMS), and the move goes live with the next publish. `register_template_version` refuses a breaking change unless the major goes up (`breakingChanges` in `@signforge/compiler/versions`), so a move within one major always fits.

An automatic move changes what a screen shows with nobody looking. Even a fix can shift a layout someone tuned for a demo (#616–#618).

## Considered Options

- **Minor and patch versions move spots automatically at the next publish.** Rejected: the publish would carry a change nobody chose, and its preview and approval would show a draft that never changed.

Owner decision, 2026-11-29 (#451).
