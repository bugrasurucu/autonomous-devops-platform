## What changes

<!-- One or two sentences: what this pull request does and why. -->

## How it was checked

<!-- Commands you ran and what they printed, or screenshots for UI changes. -->

- [ ] `npm --prefix backend run lint` and `npx --prefix backend tsc --noEmit`
- [ ] `npm test` (backend unit tests and runner tests)
- [ ] Integration tests if the change touches the database, the pipeline or the watcher (see CONTRIBUTING.md)
- [ ] `npm --prefix frontend run lint` and `npm --prefix frontend run build` for UI changes
- [ ] README or `docs/` updated when behaviour, settings or routes change
- [ ] No secret, token or key appears in a response, a log line or the audit log
