# They Keep Asking

A customer asked for something we don't carry, and left. No report shows that. This puts their words in Jira and brings an answer back to the person they asked.

![They Keep Asking](../pictures/they-keep-asking.png)

**[Try it in a browser](https://jira-apps-88691130749.us-central1.run.app/they-keep-asking/)** with pretend data. No Jira needed.

Built with Atlassian Forge, Forge LLMs, Forge Realtime, Claude, Jira, Custom UI, Forge storage, Rovo, JavaScript.

## The problem

A customer asks me for a shower door seal. We don't carry it. They leave.

I tell my boss. He writes it down, and he'll get to it when he remembers. Next day somebody else asks me for the same thing. I get tired of telling people no on stuff we could easily order, even just a few to try.

Nobody is counting. The sale never happened, so it isn't in any report. And after a while people stop bringing it up, because nothing ever comes back.

## What it does

**Type what they said and tap once.** We don't carry it. We're out. Couldn't find it. That's the whole job for the person on the floor, and it works on a phone.

**If it's already on the list, it's one tap.** Press +1 next to it. No typing with a customer standing there.

**The next person's request lands on the same ticket.** People don't use the same words. "Shower door seal", "the clear thing at the bottom of the shower door" and "sello para la puerta de la regadera" are one Jira ticket with a count on it. If the app isn't sure, it asks you. Sizes stay apart, so a 1 x 1 x 3/4 tee never gets mixed with a 1 x 3/4 x 1.

**Whoever orders has to answer.** They see how many people asked, how many left without buying, and what that's worth if somebody typed a price. Then they pick one: order it, try a few, or say no and why. If customers just couldn't find it, the answer is where it is. If the shelf is empty, the answer is when more is coming.

**The answer comes back to the floor.** Everybody who logged it sees it, and the next time a customer asks, the app says what to tell them. "They said yes. Coming January 14." That's the part I care about most. It's the reason to keep logging. If January 14 goes by, it stops promising: "It was due January 14. Check if it came in before you promise it."

**It moves while you watch.** Leave the list open in the office. When somebody on the floor logs one, the number goes up by itself. When the office answers, the floor sees it without reloading.

You can also tell the Rovo agent "a customer just asked for a gate lock and the shelf is empty", or ask it what people keep asking for.

## How it's built

The page runs on Forge and works on a phone. What you typed is saved before the AI runs and before the ticket is made, so a slow model or a ticket that fails doesn't lose it.

If the words already match something on the list, no AI is used. If they don't, Claude looks at the list, and the last few ways people asked for each thing, through Forge LLMs and says whether it's the same thing. Then plain code checks that answer. If Claude names something that isn't on the list, or the sizes don't match, it stays on its own. If the words barely overlap, the app asks the person before it joins anything. Joining two things that aren't the same is worse than asking.

Each item gets one Jira ticket, created and updated as the signed-in person. The answer is saved, posted as a comment, and moves the ticket. If somebody closes the ticket in Jira without a reason, the app asks for one.

Every request counts as one person. If the same customer comes back and asks again, that's two. The app's own screens don't show who logged what. Jira does: the first person is the ticket's reporter, and the app asks Jira to add everyone else who logged it as a watcher.

The live part is Forge Realtime. All it sends is "something changed". Each page then asks for the list itself, as the person looking at it. There's no server of mine and no API key.

## What was tested and what is assumed

One mistake would have been bad in my aisle. People type ½ on a phone, and the app read ½ and ¾ as no size at all, so two different couplings would have gone on one ticket. A reviewer caught it. Now there's a test for it. 47 automated tests pass, and they also cover two people logging at once, the AI getting it wrong, and Jira failing halfway.

I ran it in real Jira, with two windows open next to each other. "The clear thing at the bottom of the shower door" went onto the shower door seal ticket by itself, and so did the Spanish one. That one matched on words the app already knows, with no AI. Spanish it doesn't know gets a question first. For "the rubber strip under my glass shower" it asked me first. Answering moved the ticket and the answer came back to the page. The Rovo agent read the list back correctly. Then I installed it from the public link on a clean site and ran the steps below, except Rovo.

So far I'm the only one who has used it. Each company's Jira gets up to 100 AI calls a day, then the app falls back to matching words. It holds about 4,000 requests per project.

The dollar number only counts people marked as "left" in the last 30 days, times a price somebody typed. I'd rather show a small number that's true.

## Run the tests

```bash
npm install
npm test
npm run build
```

To put it on your own Jira site you need the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/). Run `forge register` first, so it gets its own app id.
