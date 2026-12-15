# Case study: Vibe Review

_Draft. Written by Ashley Cunningham, product designer._

**In short:** product designers had started building real, clickable prototypes with AI tools, but the review process around them hadn't caught up. I designed and built Vibe Review, a self-hosted service that gives code prototypes the review workflow design teams already know from static mocks: clickable previews, pinned comments, versions with reasons, and private sharing, installed once inside the company's own cloud.

## Context

The design teams I worked with build lo-fi, clickable wireframes with Claude and Kiro, sometimes starting from a Figma tool. The design systems team gives them steering files so the AI tools follow the company's components and rules. The output is good: a folder of HTML and CSS that behaves like the real product.

What happened next was the problem.

## The problem

- **No safe place to share.** Unreleased work can't go on public hosting. A repo and a deploy pipeline meant asking dev or IT for access, and waiting.
- **Feedback without an anchor.** Business leads replied in Teams threads, emails and meetings: "the second screen", "that button near the top". Designers had to work out what each comment referred to.
- **No memory.** Files named `final-v3-really-final.html` don't say what changed, when or why, so the same debates came back.
- **No link to the work around it.** Change requests didn't reach Linear or monday.com, where the rest of the team tracks work.

## Who it's for

- **Designers** push versions and say what changed and why.
- **Business leads and stakeholders** review, pin comments on the exact spot, request changes or approve.
- **Developers** pick up an approved version later, with its history, its Figma and ticket links and the steering files it was built against.
- **IT** installs it once and then stays out of the way.

## Design principles

1. **Install once, then no tickets.** The key value is that a company sets it up in its own stack one time. After that, designers push on their own, from the browser or with `vibe push` from their tool.
2. **Use a familiar review model.** Stakeholders already know how to review in design tools: click through screens, drop a pin, reply, resolve. I kept that model so nobody has to learn a new one.
3. **Every version carries its reason.** "What changed" and "why" are part of each upload, so the history explains itself.
4. **Private by default.** Company sign-in with Microsoft Entra ID, and prototypes served from a separate sandboxed origin with signed, expiring links, so uploaded code can't reach the app or anyone's session.
5. **Calm by design.** Review is focused work. The interface is quiet, like Notion or Coda: warm greys, one blue for actions, coral for pins, light and dark modes.

## Process

1. **Problem framing.** Mapped the designer, lead and developer journeys and where each one stalled.
2. **Reference prototype.** Built a working prototype first, to test the flows (spaces, versions, pinned comments, sharing) with real clicks before building the service.
3. **Self-hosted service.** Rebuilt it as a standalone Node and TypeScript service with Postgres, Azure Blob storage, Entra ID roles, a push CLI, Teams notifications, and change requests that become Linear issues or monday.com items. Azure first, plain Docker for any other cloud.
4. **Open release.** Published it under the AGPL with a commercial license option, so any company can self-host or fork it.

## What I built

- Clickable multi-screen previews, with desktop, tablet and phone frames
- Version history with what, why, who, when, source tool, Figma link and ticket link
- Pinned, threaded comments with resolve, request changes and approve
- Compare versions, and an "All screens" overview with open pins
- Spaces and a home screen to organise projects by team
- Project collaborators invited by work email
- Design-system steering files recorded with each version
- Teams, Linear and monday.com integrations
- Installable app with light and dark modes

[Watch the walkthrough](media/demo.mp4).

## Outcome

_To fill in once teams have used it: number of projects and versions, time from prototype to feedback, how many change requests reached Linear or monday.com, and quotes from designers and leads._

## What I learned

That when sharing files with teams the links will need to stay private and for that to work the org will need to host the repo internally for privacy. I think this still a challenge since designers dont get access to internal teams dev invironment usually. This will require a eng adopter to support the design teams request and help maintain the repo.

## What's next

- Test with more teams and measure the feedback loop
- More sign-in options beyond Microsoft
- A hosted version for teams that don't want to run it themselves
