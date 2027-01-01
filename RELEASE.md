# Release procedure

1. Run `npm ci` and `npm run test:all` locally.
2. Update `version` in `package.json` and summarize user-visible changes.
3. Commit the version bump and create an annotated tag such as `v0.2.14`.
4. Push the commit and tag. GitHub Actions immediately builds Windows NSIS and
   Linux AppImage/DEB packages, then attaches them to the GitHub Release.
5. macOS DMG/ZIP is intentionally separate because GitHub-hosted macOS runners
   can have a long queue. Run the `Release macOS` workflow manually with the
   existing tag when a macOS runner is available; it adds artifacts to the
   existing Release.
6. Verify fresh install, upgrade, settings/bookmark preservation, and uninstall
   behavior on each target OS.
7. For signed releases, configure `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`,
   `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` repository secrets before
   tagging.

Unsigned builds are acceptable for development, but release builds should use
code signing whenever certificates are available.

## Widevine / VMP signing (DRM video)

tamago uses castLabs' Electron for Content Security
(`github:castlabs/electron-releases#v45.5.0+wvcus`) so the Widevine CDM is
available for Prime Video and similar DRM services. The CDM alone is not
enough: production playback also needs a VMP (Verified Media Path) signature
from castLabs EVS. The service is free, but it needs an account.

One-time setup (account owner only):

```sh
python3 -m pip install --upgrade castlabs-evs
python3 -m castlabs_evs.account signup
```

Local check (sign the Electron used by `npm start`):

```sh
python3 -m castlabs_evs.vmp sign-pkg node_modules/electron/dist
```

Packaged builds are signed by the electron-builder `afterPack` hook
(`scripts/vmp-sign.js`) when these environment variables are set:

- `EVS_ACCOUNT_NAME` — EVS account name
- `EVS_PASSWD` — EVS account password

Without them the hook skips signing and the build keeps the development VMP
signature, so DRM video will not play. Linux has no VMP and is never signed.

For CI, add `EVS_ACCOUNT_NAME` and `EVS_PASSWD` as repository secrets
(Settings > Secrets and variables > Actions), install the client in the
release workflow (`pip install castlabs-evs`), and pass the secrets as
environment variables to the build step. EVS authorization tokens expire
about monthly; with the account name and password in secrets the client
re-authenticates itself, otherwise run
`python3 -m castlabs_evs.account reauth` locally.

Note: on macOS VMP signing must happen before Apple code signing (the
`afterPack` hook satisfies this). On Windows, if Authenticode signing is
introduced later, check the ordering again.
