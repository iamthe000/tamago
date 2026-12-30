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
