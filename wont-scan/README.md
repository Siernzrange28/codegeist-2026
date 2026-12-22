# Won't Scan

The same companies send boxes that won't scan, every day. Count them, tell them, and see if it stops.

![Won't Scan](../pictures/wont-scan.png)

**[Try it in a browser](https://jira-apps-88691130749.us-central1.run.app/wont-scan/)** with pretend data. No Jira needed.

Built with Atlassian Forge, Jira, Custom UI, Forge storage, Forge Realtime, Rovo, JavaScript.

## The problem

I used to work where packages come through all day. There's a desk for the ones that won't scan, and at night there's a bunch of them. The label is creased, or it's on the edge of the box, or there's an old one still on it. Somebody prints a new one, sticks it on and sends it. Then the next one.

After a while you know the companies. It's the same ones every day with the same problem. And nobody tells them. The scanner just says no, somebody fixes it by hand, and tomorrow there's another stack.

The numbers might exist somewhere, but they never turn into somebody picking up the phone.

## What it does

**Two taps.** Who sent it. What's wrong with it. The second one is a picture, because nobody at a dock has time to read. If there's a whole stack, press plus. If you have the tracking or PO number, type it in, so they can find that exact box.

**One ticket per company and problem.** Twenty three creased boxes from the same place is one Jira ticket with a 23 on it. If somebody types the name a little different, the app asks "Same as Fernwick Candles?" before it adds anything.

**Not everything is the shipper's fault.** Sometimes there was no truck for it. Sometimes it went down the wrong belt, or a hazmat box ended up in the wrong area. Press **It's not on them** and it gets counted on us. It never goes against a company.

**The message writes itself.** It says how many boxes, on how many different days, what was wrong and how to fix it. "Stick the label on the flattest side and smooth it down before it ships." You can add a photo of one so they can see it. Copy it or open it in your email.

**Then it checks if it worked.** Press "I told them" and the app shows how many came per week before, and how many come now. If it drops by 80% or more, the ticket closes. If it starts again, the ticket opens again.

**Still coming?** The second message is firmer. It gives the before and after, asks for a date, and can say you may send the next ones back. You can also write down what they told you, so the next shift knows.

**It tells you what tonight looks like.** After a few weeks it says things like "Tuesdays usually bring about 14. Most from Fernwick Candles." That's one more person on the desk, or not.

**The office sees it move.** Leave the list open. When somebody at the desk taps a box, the number goes up by itself.

You can also ask the Rovo agent "Who should we call first?" and it reads the same list.

## How it's built

The page runs on Forge and works on a phone. Every box is saved first, then the ticket gets updated as the signed-in person.

The message is put together by plain code from the real counts, so it can't make up a number. The AI part is the Rovo agent. It can read the list and hand you the message, and it asks before it logs anything.

"Before" is the average per week over the four weeks before you told them, or less if you just started counting. "Now" is the average since then, over the last two weeks at most. It waits a full week before it says anything, and it only says "stopped" when none came for a week. It counts boxes, not percent, so if a company just ships less that week, their number drops too.

It does everything as the signed-in person, so Jira's own permissions apply. The live part is Forge Realtime. It only says "something changed", and each page then loads the list for itself. The names, the counts and what a company told you are saved in Forge storage, and the message leaves only when you send it.

## What was tested and what is assumed

I ran it on two real Jira sites with made-up companies. On one, 51 boxes from six companies turned into six tickets. I logged one more box, opened its ticket, copied the message and pressed **I told them**. Then I asked the Rovo agent who to call first. It skipped the company I had just told and picked the next one.

On the other site I installed it from the public link, the way you would. I logged two boxes there and the second one landed on the same ticket. That's also where I found a bug. In a help desk project where I wasn't an agent, Jira let me make the ticket but not edit it, and the app only said it "didn't update." Now it tells you why, and the box still counts.

With two windows open, I tapped a box in one and the other went from 22 to 23 without a refresh. Filming that is how I caught the last bugs. It said "Mostly on Tuesdays" after one Tuesday, and it named the same PO twice. 67 automated tests pass.

I haven't tested logging a box through Rovo, or the email button inside Jira. The six a week to one, the second message and the Tuesday guess in the video are made up, to show what the page says after a few weeks. Nobody has waited a real week with it.

Time lost is the count times 1.5 minutes. That's the figure [Cognex uses](https://cog-p-001.sitecorecontenthub.cloud/api/public/content/WP_When_99_Percent_Isnt_Enough_EN) for fixing one label by hand. You can change it to what it really takes at your place.

## Run the tests

```bash
npm install
npm test
npm run build
```

To put it on your own Jira site you need the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/). Run `forge register` first, so it gets its own app id.
