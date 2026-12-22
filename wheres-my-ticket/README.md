# Where's My Ticket

Your request has waited 31 days. The last 20 like it took 15 days or less. Here's whose turn it is.

![Where's My Ticket](../pictures/wheres-my-ticket.png)

**[Try it in a browser](https://jira-apps-88691130749.us-central1.run.app/wheres-my-ticket/)** with pretend data. No Jira needed.

Built with Atlassian Forge, Jira, Jira Service Management, Custom UI, Forge storage, Rovo, JavaScript, SVG.

## The problem

You ask the help desk for a photo editor. The page says "Waiting for approval". Waiting for who? Is a week normal? Did somebody forget?

You can't tell, so you write "any update?" Now the help desk has to stop and answer that too.

People have been asking Atlassian to show who has the ticket since 2014. [That request has 906 votes.](https://jira.atlassian.com/browse/JSDCLOUD-328) One comment on it says "i really expected this to be a default feature of JSM."

## What it does

One box at the top of the request page, and a smaller one on the form before you send it.

**It says what's holding things up, in one sentence.** "It's waiting for Alana Grant to say yes." "Nobody has picked it up yet." If the team asked you something, it says it's your turn and shows you the question.

**It shows how long these really take.** Every dot is one of the last 20 finished requests of the same kind on that desk. The flag is yours. In the video, all 20 were done inside 70 days and this one is 18 months in. You don't have to read anything to see that something is wrong.

**You see it before you ask, too.** The request form shows the same dots: "Half of the last 20 like it were done in 12 days, most in 47 days." So you know what a normal wait looks like before you send anything.

**When the wait gets long, you get one button.** It reminds the person who is holding it up, once a day at most. Before that it tells you when you can ask. If you don't have a Jira license you see everything except that button. You can still write a comment under it.

**The help desk gets a page too.** The slowest requests are on top, measured against how long that kind usually takes, and it says whose turn each one is. The desk picks what customers see: full name, first name or no names at all. The preview changes as you press. With first names, a reminder about a missing yes still tags that person, or it would never reach them.

You can also ask the Rovo agent "Where is ITS-6256?" and get the same answer in two sentences.

## How it's built

It works in Jira Service Management, Jira and Rovo together. The customer sees the box on their request in the help center. The desk sees its list in Jira. Anyone can ask Rovo, and all three give the same answer.

Both boxes are Forge portal modules, so customers without a Jira license can see them. The desk page is a project page. They all read the same request and use the same rules, in this order: is it done, is somebody's yes missing, did the team ask the customer something, does anyone have it, have they started.

I don't use an average. One ticket that sat for a year would ruin it. The app keeps the last 20 finish times, shows all of them and only calls a request slow when it passed 8 out of 10. With fewer than five finished requests it says so and doesn't guess. Cancelled and declined tickets don't count.

Customers can only see requests they're already allowed to open. The app asks Jira about that before it looks anything up.

The reminder was the hard part. Two people can press it at the same moment, so the app reserves the day's reminder in Forge storage first and only one goes out. No AI writes any of the words. They come from plain rules.

Everything runs on Forge and saves in Forge storage. The only thing the app keeps is finish times, the desk's setting and who was reminded today.

## What was tested and what is assumed

I ran it on a real Jira Service Management site with made-up customers: the form before you send it, waiting for a yes, being worked on, done, a real reminder sent and shown on the page, and the Rovo agent answering correctly. 64 automated tests pass. It also has an MCP tool that I haven't tried live.

The best catch in review was my own desk page. The customer saw "it's your turn" and the desk saw "somebody has it" for the same ticket, because only one of them read the last comment. A page that's supposed to settle whose turn it is can't disagree with itself. Now both read it.

The first question a desk asks may be about names. That's why they can be turned off.

## Run the tests

```bash
npm install
npm test
npm run build
```

To put it on your own Jira site you need the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/). Run `forge register` first, so it gets its own app id.
