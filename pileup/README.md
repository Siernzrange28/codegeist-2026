# Pileup

The VPN goes down. Nine people tell you nine different ways. Answer once.

![Pileup](../pictures/pileup.png)

**[Try it in a browser](https://jira-apps-88691130749.us-central1.run.app/pileup/)** with pretend data. No Jira needed.

Built with Atlassian Forge, Jira, Jira Service Management, Custom UI, Forge storage, Forge Realtime, Rovo, JavaScript.

## The problem

Something breaks and the tickets come in. "VPN will not connect." "vpn down??" "No shared drives." It's one problem, but it's nine tickets, so somebody pastes the same answer nine times. Then it gets fixed and they do it nine more times.

People have asked Atlassian for this. [The request to merge tickets has 1,235 votes.](https://jira.atlassian.com/browse/JSDCLOUD-4685) One person wrote "I get multiple users inputting the same ticket - let's merge them!"

I didn't want to merge them. Each of those people still wants an answer on their own ticket.

## What it does

A page in your Jira project that puts tickets about the same problem in one pile.

**Write it once.** Everyone gets it on their own ticket, with their own first name. If one ticket doesn't belong, press **Not this** and it's left out.

**You get eight seconds to stop it.** Sending the same thing to nine people is a big button to press, so there's a countdown and a Stop.

**When it's fixed, do it again.** Same pile, one more reply, and the tickets close.

**Wrong pile? Take it back.** For 24 hours the replies can come off the tickets, and the ones it closed get opened again. Jira may have emailed people already. Those can't be pulled back, so the page says that before you press send.

**Two people on the desk?** When the VPN dies, everybody opens the same page. If somebody else answers the pile first, your page says who did it and your countdown stops. I tried it with two windows side by side. The second one knew in under a second.

If more people report it after you answered, the pile says how many are new and only they get the reply.

**The boss sees what keeps breaking.** A second tab counts the problems you already answered: how many times each one came back, how many people it hit, and how long the first answer took. Orders like "I need a second monitor" stay out of it, because nothing broke. If the same thing keeps coming back, answering faster isn't the fix.

You can ask the Rovo agent "Which tickets here are the same problem?" It can look, but it can't send. A person presses that button.

## How it's built

It works in Jira, Jira Service Management and Rovo together. The desk sees the piles in Jira. On a service desk ticket, the reply goes to the customer's own request. Rovo can find the same piles.

The piles come from plain word matching, not AI. Words the whole desk uses every day count for little. A word like "VPN" or "809" counts for a lot, and tickets close together in time are more likely to be the same thing. It keeps the pile strict. If a ticket is close but not sure, it shows up under "Probably the same too" and a person decides.

The hard part was making sure nobody gets the same message twice. Forge stops a function after a while, so nine or ninety replies may take a few trips. Each send has its own id, each ticket is saved as it's answered, and a retry picks up only what's left. If Jira doesn't answer, the app checks the ticket for the reply before it tries again. If it stops partway, the page says how many went out and gives you **Finish the rest**.

Replies post as the person who pressed the button, so Jira's own permissions apply. The app never picks a "cancelled" or "duplicate" step to close a ticket.

The live part is Forge Realtime. One page tells the others "I answered these tickets", with the person's name and the ticket keys. Nothing written in a ticket is in there. I don't run a server for any of this.

## What was tested and what is assumed

I ran it on a real Jira Service Management site with made-up tickets. It answered nine people, then closed all nine tickets, and I checked the customer's own page. Taking replies back worked. The first time, the closed tickets stayed closed. I fixed that and ran it again, and both opened back up. They landed on In Progress, because that desk has no step back to where they started.

Two mistakes would have been embarrassing. In one version a ticket could close before its person was told anything. In another, somebody I'd left out with **Not this** got put back when I opened a different pile. AI reviewers caught both, and now there's a test for each. 68 automated tests pass.

It takes three tickets to make a pile. It looks at open ones from the last 30 days, up to 200. It matches words, so two people who describe the same outage with nothing in common won't land together until you add one by hand.

## Run the tests

```bash
npm install
npm test
npm run build
```

To put it on your own Jira site you need the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/). Run `forge register` first, so it gets its own app id.
