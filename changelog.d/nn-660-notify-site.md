### Added

- `.github/workflows/notify-site.yml`: publishing a release (not a draft or a prerelease) sends one `source-released` dispatch to `zheref/bankai-site`, so the site's sources refresh starts at once instead of at its next poll. The token is minted from the Jiraiya GitHub App for that one repository with contents write only; while `JIRAIYA_APP_ID` or `JIRAIYA_APP_PRIVATE_KEY` is unset, or the token or dispatch is refused, the run fails saying the site was not notified and the release stays published (#660).
