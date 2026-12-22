# Empty Shelf

The system says one. The bin is empty. I still need 20 inches of pipe.

![Empty Shelf](../pictures/empty-shelf.png)

**[Try it in a browser](https://jira-apps-88691130749.us-central1.run.app/empty-shelf/)** with pretend data. No Jira needed.

Built with Atlassian Forge, Jira, Custom UI, Forge storage, Forge Realtime, Rovo, JavaScript, SVG.

## The problem

A customer needs 20 inches of half-inch pipe. I find the 12 and the 4. The computer says I have one 3-inch piece left. I reach in. Nothing.

I can figure out another way to get to 20. But once I help the customer, who's going to remember to fix that count? The next person gets sent right back to the same bin.

## What it does

When a bin turns out empty, one button finds the customer another way to 20 inches and gives the next shift a bin to count.

I put the pipe on a tape measure in Jira. The yellow labels tell me what to pull. If the bin is empty, I tap it and press **It's empty**.

In the demo, two 6s, a 4 and a 2½ get me back to 20 inches with three couplings. The price goes from $11.55 to $13.85. I can tell the customer the difference before I pull anything.

That same tap opens a Jira task. It has the bin number, what the customer asked for and both builds. The next person to open the project gets the second build right away. They don't have to read my ticket first.

If they already have the page open, it changes in front of them: "Somebody just marked B-14-B1 empty. This build goes around it." That matters on a busy day, when two people are pulling from the same shelf.

**Try closing the ticket without counting.** Jira says Done. Empty Shelf still has one on record, keeps the bin out of the build and asks for the count. The stock only changes when somebody checks the bin and enters zero. If they find the piece and put it back, they press **Restock to 1**. If the task is still open, that closes it.

**Whoever runs inventory gets a tab too.** It says which bins to count first and which ones keep being wrong. On my Jira test shelf one bin got reported empty 7 times. At that point counting it again isn't the fix. Something is wrong with that bin.

## How it's built

The project page runs on Forge. It reads lengths in English and Spanish with plain rules. The solver checks pieces against the stock in each bin and includes the couplings. If it can't hit the length, it shows the nearest options. It won't quietly round the order.

A project admin can paste in 2 to 12 bins. Swap the six demo bins for two of your own, open the page again, and it gets to 20 with a 10, a 9½ and one coupling for $9.40.

Ask Empty Shelf Helper in Rovo what to pull, without naming the bins. On that shelf it answered A-01 and A-02 and the same $9.40. The agent calls the solver. It can read the project shelf, but it can't open tickets or change stock.

The hard part was keeping the count straight when two people tap, or Jira doesn't answer. Conditional writes in Forge storage reserve the request for that bin. A repeat tap can find the existing task. If a create times out, the app checks Jira before it offers a manual retry. A hidden issue or a slow search can still lead to a duplicate. Jira calls use the signed-in person's permissions.

The live part is Forge Realtime. All it says is "something changed", and each page then loads the shelf again as the person looking at it.

## What was tested and what is assumed

Both shelves were run start to finish in real Jira, and the solver was checked against 313 target lengths. The AI tools named below ran most of those tests on my Jira test site.

The stock and prices are made up, and nothing connects to store inventory. The pipe demo only does half-inch pipe. I allowed half an inch for each coupling, so check a real joint first. A count is all or nothing for now: zero, or back to what the system said. If you find 2 out of 5, there's no way to type that yet.

With two windows open, I marked a bin empty in one and the other one switched builds by itself. Putting it back worked the same way. 120 automated tests pass.

## Run the tests

```bash
npm install
npm test
npm run build
```

To put it on your own Jira site you need the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/). Run `forge register` first, so it gets its own app id.
