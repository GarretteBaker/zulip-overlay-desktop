# Iliad Overlay privacy policy

As of 1 December 2026 (draft: the Ask Muse sections describe a feature that is not released
yet). This covers the Iliad Overlay desktop app and browser extension, the overlay service they
talk to at `https://mcp.iliad.ac/overlay`, and what they send to Muse, Iliad's assistant, at
`https://mcp.iliad.ac/muse/compose`. Iliad Overlay is unofficial; it is
not made or endorsed by Zulip. Zulip's own handling of your data is described in Zulip's policies.

## What the app and extension do on your machine

They change how the Alignment Theory Zulip organization's web page
(`alignment-theory.zulipchat.com`) is drawn. They run on no other site. Your Zulip password and API
key are never read, stored or sent anywhere by the overlay. Settings (which features are on, your
six reaction emoji, the time-gap threshold, folded topics, the sort order) stay in your browser's
storage for that site.

## What is sent to the overlay service

Only what votes and inline reactions need:

- **Who you are.** To sign in, the overlay sends one direct message from your Zulip account to the
  bot "Overlay", containing a one-time code, and deletes it afterwards. That tells the service
  your Zulip user id. The service gives back a token, kept in your browser's storage for the Zulip
  site and sent with later requests. The token lasts 90 days.
- **Your votes.** For each vote: your Zulip user id, the id of the topic or message, and whether it
  is up or down. Other users see only the total score. The service has to record who cast each
  vote to stop double voting, so its administrator is technically able to look.
- **Your inline reactions.** Your Zulip user id, the message id, the position of the passage in the
  message, a hash of the passage, and the emoji. Other users of the overlay see your name on an
  inline reaction, as with ordinary Zulip reactions.
- **Which messages are on your screen.** To show scores, the overlay asks the service about the
  ids of the public-channel topics and messages you are looking at. These requests are not stored.

No message text is sent to or stored by the overlay service. Nothing is sent to it about private
channels or direct messages, except private channels the organization has specifically enabled
for testing.

## What is sent to Muse, and only when you ask it

Nothing goes to Muse until you press "Ask" in the Ask Muse panel (opened with the Ask Muse
button among the compose box's buttons), or ask Muse to edit one of its replies. Then:

- **Who you are**: the same overlay token, which tells Muse your Zulip user id.
- **For a question**: the question you typed; the text in your compose box at that moment (your
  draft); the channel id and topic you are writing in; and, if you tick the box, the id of the
  message you have selected. Muse then reads that topic's recent messages and the selected
  message itself, with your access, as it does when you mention it in a topic. This works in
  channel topics only, public or private; never in direct messages.
- **For an edit of a Muse reply**: the id of the message and the instruction you typed.

The answer is shown only to you. The overlay never posts it: "Insert into draft" puts it in your
compose box, and sending is yours to do.

Muse is run by Iliad on the same server. To answer, it sends your question, your draft and the
messages it reads to the AI model provider it uses (OpenAI or Anthropic, as for any question put
to Muse on Zulip). Muse keeps the question, the draft and the answer for 24 hours so the answer
can be fetched, and keeps its working transcript of each request, which contains them, with the
transcripts of its other requests; those are readable by the server's administrators.

The service's web server keeps ordinary request logs (time, address path, your IP address as seen
by the server) for troubleshooting.

## What is not done with it

The data is used only to provide votes, inline reactions and Muse's answers. It is not sold, not shared with
anyone outside the people who run the service for Iliad, not used for advertising, and not used to
build profiles of anyone.

## Where it is kept, and for how long

On a server Iliad rents in Germany (Hetzner), in a database readable only by the service's own
account and the server's administrators. A copy is made daily on the same server. Votes and inline
reactions are kept until you withdraw them or ask for them to be deleted.

## Your choices

- Withdraw a vote or inline reaction in the app by clicking it again.
- Turn votes and inline reactions off in the overlay's settings (the ◧ button); the overlay then
  does not use the service for them.
- Turn "Ask Muse" off in the same settings, or simply do not press it: nothing is sent to Muse
  otherwise.
- Ask for everything stored under your Zulip user id to be deleted, or for a copy of it, by
  writing to Garrett Baker on the Alignment Theory Zulip organization, or by opening an issue at
  https://github.com/GarretteBaker/zulip-overlay-desktop/issues.

## Changes

Changes to this policy are made in this file; its history is public in this repository.
