## What and why

<!-- What does this change, and why? Link the issue if there is one. -->

## How it was tested

- [ ] `npm test`
- [ ] `npm run e2e`
- [ ] Tried it in Chrome (describe what you checked)

## Checklist

- [ ] Each function does one thing; new pure helpers live in `extension/lib/` and have unit tests
- [ ] No silent `catch`; errors are logged with the module prefix or `FTTrace`
- [ ] No API keys or full selected text in logs
- [ ] No remote code; any new third-party code is vendored and its license added to `THIRD_PARTY_LICENSES.txt`
- [ ] README / docs updated if behaviour changed
