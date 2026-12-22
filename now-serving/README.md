# Now Serving

Ask Rovo who's waiting on you. See what they need, check your reply and send it without opening the ticket.

![Now Serving](../pictures/now-serving.png)

**[Try it in a browser](https://jira-apps-88691130749.us-central1.run.app/now-serving/)** with pretend data. No Jira needed.

Built with Atlassian Forge, Jira, Jira Service Management, Custom UI, Forge storage, Rovo, JavaScript, SVG.

## The problem

Sam asked if he could have the old laptop for his trainee. His request was sitting in Jira with everything else.

I asked Rovo who was waiting on me. It found Sam and two other people. I told it what to say. It showed me the ticket number and the exact reply, and nothing went out until I pressed confirm.

That's a test with made-up people, but it's the part I wanted. Jira tells me about everything. Somebody changed a field. Somebody moved a ticket. I wanted to know who couldn't get on with their day until I answered.

## What it does

One page with people on it, not tickets.

**Each person has a face, what they need in one line, and how long they've waited.** The wait is a tally, like counting days on a wall. One mark per day. At 20 it stops drawing and says "20+ days", with the real wait next to it. Whoever has waited longest is on top.

**You answer right there.** Yes. No. A quick reply. "It's done." Or **Tomorrow**, and it comes back at 8 in the morning. If it isn't yours, press **Not mine** and say who should have it. That leaves a note for the team and takes it off your page.

A yes or a no in Jira can't be taken back, so both give you four seconds to stop. The rest has an Undo.

It finds an approval that needs you, a question somebody asked you that never got an answer, work that's blocked by yours, a customer who wrote last on a request you hold, and a ticket you filed where the team is waiting for your answer.

When you're through, it says "Nobody is waiting on you."

**The boss gets the other side.** Press **Waiting on my team** and pick a project. It shows who is holding somebody up, who's waiting, and for how long. Each waiting person is on there once, even if they're stuck on four things. Work that nobody has taken comes first, because handing it to somebody is the quickest fix. It only shows open work. It's there so you can help, not keep score.

You can also ask the Rovo agent "Who is waiting on me right now?"

## How it's built

It works in Jira, Jira Service Management and Rovo together. Approvals and waiting customers come from the service desk. Blocked work and unanswered questions come from Jira. Rovo reads the same list.

It's a Forge page in the Jira **Apps** menu. It asks Jira for approvals, blocked work and requests you hold, and reads recent comments to find questions you never answered. It runs as the signed-in person, so it only shows what they can already open. Everything goes to Jira as them.

I had to decide when somebody is really waiting. "FYI" with your name in it isn't a question, so it goes under the people who asked you something. If anyone on the team already answered the customer, it's off your page. If a teammate gives you a task, that isn't a person stuck without an answer, so it isn't there either. If you can't approve it, you never see a Yes button.

Pressing twice or having two tabs open won't post two answers. The app reserves each action in Forge storage before it does anything. If Jira goes quiet halfway, it reads the ticket before it sends anything again.

Forge storage keeps what you hid, what you snoozed and, for a week, what it needs to undo things. The tickets stay in Jira.

## What was tested and what is assumed

I ran it on a real Jira site with made-up people. Four approvals and one decline went through and I checked each one in Jira. A reply showed up on the customer's request, a blocker was moved to Done, and Undo worked on Tomorrow and Not mine. 56 automated tests pass.

An AI reviewer caught a bad one. If a coworker asked you something in an internal note, your answer went out where the customer could read it. Now it stays internal. I checked that in Jira both ways.

The Rovo agent listed the right people. Then I told it to answer one of them. It showed me the reply, waited for me to press confirm, and posted it where that customer can read it. I checked the comment in Jira. There's also an MCP tool that lists who is waiting. I haven't tried that one live.

Jira can't search for "comments I never answered". The app checks the newest 100 comments on up to 100 tickets that mention you and changed in the last 30 days. Older ones don't show up.

## Run the tests

```bash
npm install
npm test
npm run build
```

To put it on your own Jira site you need the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/). Run `forge register` first, so it gets its own app id.
