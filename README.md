# Synqonix for VS Code

Browse your tasks, sprint and backlog in the activity bar. Update tasks, comment, track time and see who mentioned you without leaving the editor.

## Using it
1. Run **Synqonix: Sign in (browser)** (opens the web app to approve) or **Synqonix: Sign in with an API token**.
2. Pick a workspace and project (the view toolbar has pickers).
3. Right-click a task and choose **Start task** to make it your current task. By default, **Start task** assigns the task to you and moves a To Do task to the first available in-progress status. You can change both actions in settings and optionally start a timer.
4. Starting a task leaves your Git branch unchanged. Choose **Create branch** to create a local branch or select an existing one. Linking a branch to the task requires a GitHub repository connected to the project. You can also run **Synqonix: Create or link branch** later. For a new branch, confirm or edit the suggested name and choose a base if prompted.

Settings are under `synqonix.*` (API/web URLs, notification polling, what "Start task" does, commit-message prefill).

## Developing
Use Node.js 22 for local development and API integration tests.
```bash
npm install
npm run build          # bundle to dist/extension.js
npm run watch
npm run lint && npm run typecheck
npm test               # unit tests (fake VS Code host, real temp git repos)
npm run test:e2e       # requires a test API and Dev-Remail (SYNQONIX_API and SYNQONIX_MAIL_URL)
npm run test:vscode    # smoke test inside a real VS Code (@vscode/test-electron; needs network)
npm run package        # .vsix via vsce
```
The API types the extension relies on are written by hand in `src/api/types.ts` (only the endpoints and fields it uses), with light response checks in `src/api/guards.ts`. If a server answers with something the extension does not expect, it shows *Extension mismatch with API, contact your admin*. `npm run test:e2e` is the check against a real server.

Press **F5** (Run Extension) to try it in a development host. `src/core` has no `vscode` imports and is unit-tested directly; `src/ui` is the VS Code glue.

## Releasing to the Marketplace
1. Create a publisher (`synqonix`) at <https://marketplace.visualstudio.com/manage> and a Personal Access Token with *Marketplace → Manage* scope.
2. Add a 128×128 PNG `icon` to `package.json` (not included yet) and bump `version` + `CHANGELOG.md`.
3. `npm run package:pre` builds a pre-release `.vsix` to try locally (`code --install-extension synqonix-*.vsix`).
4. `npx vsce login synqonix` then `npm run publish:pre` publishes on the **pre-release channel**; promote to stable with `npx vsce publish --no-dependencies` once it has soaked.
Point users of a self-hosted install at the `synqonix.apiUrl` / `synqonix.webUrl` settings.
