# Contributing

## Development

```bash
npm install
npm test        # typecheck, unit tests (src/**/*.spec.ts), e2e tests (e2e/**/*.e2e-spec.ts)
npm run build
```

The e2e tests start a Vendure server with an in-memory SQLite database and mock the Cryptonly API with [nock](https://github.com/nock/nock), so they need no network access or credentials.

## Releasing

1. Bump `version` in `package.json` and `package-lock.json`, and add a `CHANGELOG.md` entry.
2. Commit that change on `main`.
3. Tag the commit `vX.Y.Z`. The tag without the leading `v` must equal `package.json` `version`.
4. Publish a GitHub Release for that tag.

The release runs [`.github/workflows/publish.yml`](.github/workflows/publish.yml), which tests the package and publishes it to npm. Keep that filename.
