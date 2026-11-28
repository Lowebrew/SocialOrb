# Security policy

SocialOrb stores OAuth tokens and credentials for the social accounts it manages, so security
reports are taken seriously and handled ahead of other work.

## Reporting a vulnerability

**Please don't open a public issue or pull request for a security problem.**

Report it privately through GitHub instead: open the repository's **Security** tab and choose
**Report a vulnerability**. Only the maintainer can see the report.

It helps to include:

- what an attacker could do, and what access they need first (none, any signed-in user, a
  particular role, a connected network…)
- steps to reproduce, or a proof of concept
- the commit or version you tested, and how it was deployed (Docker, `npm run dev`, Postgres…)

You can expect an acknowledgement within a week. Once a fix is ready it is released, and the
advisory is published with credit to you unless you'd rather stay anonymous.

## Supported versions

SocialOrb is self-hosted and released from `main`. Fixes go into the latest `main` only, so
please confirm the problem still exists there before reporting, and keep your installation up to
date (see [Updating](README.md#updating) in the README).

## Scope

In scope: the SocialOrb code in this repository, including its Docker images, compose files and
scripts.

Out of scope: weaknesses in a deployment's own setup (a public `TOKEN_ENCRYPTION_KEY` or
`SESSION_SECRET` from `.env.example`, which production refuses to start with anyway; an exposed
port; no TLS), bugs in the social networks' own APIs, and issues in third-party dependencies that
SocialOrb doesn't make exploitable. Please report those upstream.
