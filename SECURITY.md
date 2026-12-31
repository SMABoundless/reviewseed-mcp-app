# Security

## Reporting a problem

Please report a security problem privately, not in a public issue: on GitHub, open this repository's **Security** tab and choose **Report a vulnerability**. Include what you found, how to reproduce it, and which version (`package.json`) you ran.

You can expect a reply within a week. This is a one-person project, so a fix may take longer; you will be told what is planned.

## What to report

ReviewSeed handles no one's credentials or private data: it builds search strategies from public records (PubMed, PubMed Central, ClinicalTrials.gov, ERIC, OpenAlex). Its HTTP server serves only the computer it runs on unless a secret is set, because everyone it answers shares that computer's allowance at NCBI and OpenAlex. Worth reporting, for example:

- The NCBI API key (`NCBI_API_KEY`) appearing in output, logs, the view or an error message, or being sent anywhere but NCBI.
- The HTTP server answering another computer without its secret (`MCP_AUTH_TOKEN`), or answering a web page or browser extension when it serves this computer only.
- The secret appearing in output, logs, the view or an error message.
- Text from a record (a title, an abstract, a MeSH term) or from a request being run as script or markup in the view.
- A request that makes the server contact a host it should not, or send more traffic to a service than its pacing allows.

## Supported versions

Only the latest commit on `main` gets fixes.
