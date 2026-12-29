# Release

Versions reach npm through `.github/workflows/publish.yml` only, never from a local machine. n8n requires this, together with a [provenance statement](https://docs.npmjs.com/generating-provenance-statements), which links the package to this repository, commit and workflow run.

```
tag vX.Y.Z → checks → package is staged on npm → a maintainer approves it with 2FA → public
```

No npm token is stored in GitHub: the workflow logs in by [trusted publishing](https://docs.npmjs.com/trusted-publishers/). It can only stage a version. Nothing can be installed before a maintainer [approves it](https://docs.npmjs.com/staged-publishing/).

## Publish a version

1. By pull request: set the version in `package.json` and `package-lock.json` (`npm version X.Y.Z --no-git-tag-version`) and add the section in `CHANGELOG.md`.
2. After the merge, tag the commit on `main`:

   ```
   git fetch origin
   git tag vX.Y.Z origin/main
   git push origin vX.Y.Z
   ```

3. Wait until the workflow "Publish" is green. It stops if tag, version, changelog and `main` do not fit together or a check fails.
4. On npmjs.com open the package, tab **Staged Packages**, check the version and approve it with 2FA. Or reject it: then nothing is published.
5. Check the published package: `npx @n8n/scan-community-package n8n-nodes-pseudonymizer`. This includes provenance.

A published version cannot be replaced, only followed by a higher one.

## Set up once

Only a person with an npm account can do this. **It makes the package name public:** npm creates a placeholder version `0.0.0-stage`. So do it only after the publication has been approved in the company.

1. Create an npm account for the company and switch on two-factor authentication.
2. Create the package. npm links a workflow only to a package that exists, so the first staging is done locally and then thrown away. Requires npm 11.15 or later (`npm --version`), in a clean checkout of `main`:

   ```
   npm login
   npm ci --ignore-scripts
   npm run build
   npm stage publish --access public
   npm stage list n8n-nodes-pseudonymizer
   npm stage reject <stage-id>
   ```

   Do **not** approve this one: it has no provenance.
3. Link the workflow, with permission to stage only:

   ```
   npm trust github n8n-nodes-pseudonymizer --repo jankurtzgmbh/n8n-nodes-pseudonymizer --file publish.yml --allow-stage-publish
   ```

4. Publish the first version as described above **within 2 days**, including the approval. npm removes a link that has not been used successfully by then; in that case repeat step 3.
5. In the package settings on npmjs.com, under **Publishing access**, select "Require two-factor authentication and disallow tokens".
