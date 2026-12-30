# Contributing to tamago

## Development

Use Node.js 22 LTS or a compatible newer version.

```sh
npm ci
npm run test:all
npm start
```

New browser behavior should include a focused unit test. Changes that affect
startup or rendering should keep the Electron smoke test passing.

## Pull requests

Describe the user-visible change, supported platforms, security implications,
and how it was tested. Do not commit credentials, crash dumps, user profiles,
or generated `dist/` files.
