# nectic

some ting that lives in slack and chats back idk

a small slack bot for netic because apparently regular slack bots werent enough.

mention it or dm it and it replies right in the thread. chat with it all you want. but only the owner can make it actually do stuff.

## what it does

- replies in the thread when you mention it or dm it. once its in a thread it keeps following it, so you dont have to mention it every time. messages it isnt part of get ignored.
- you can just chat with it. say hi, ask it things, see what happens.
- owner only actions. post messages, react, pin, manage channels, canvases and reminders, and a bunch more. only the owner can ask for those.
- chatting never counts as a command. talking to it doesnt unlock anything.

## how it works n shit

1. you mention nectic or dm it in slack
2. it acknowledges right away so you know it got it
3. it looks at the original thread for context
4. that first acknowledgement message gets edited into the actual reply
5. any follow ups land in the same thread

thats the feel of it. heres what the code does.

## the code behind it

its plain node, bolt for slack in socket mode, sqlite for memory. all of this is read straight from the source.

**the event handler** ([`src/handler.js`](src/handler.js))

every mention and every dm goes through `handleEvent`. it skips its own messages, skips anything it already saw (a processed table keyed by channel and message ts) and skips anything not addressed to it, unless the message is in a thread its already tracking. then it checks a rate limit, starts tracking the thread and hands the event to the relay.

**threads and pending replies** ([`src/db.js`](src/db.js))

two tables do the remembering. `threads` is every thread its following, keyed by channel and thread ts. `ping_requests` is one row per message that needs an answer: who asked, which channel and thread, the original message, the ts of the acknowledgement it posted, and a status that starts as `open` and ends as `delivered` or `expired`. a reply only lands if it matches an open row.

**sending the slack update** ([`src/relay.js`](src/relay.js), [`src/thread.js`](src/thread.js))

1. it posts the acknowledgement in the thread first and saves its ts on the request row
2. it passes the message on to whoever answers
3. when a reply comes back for an open request, it checks the acknowledgement is still in the thread
4. part one of the reply goes in with `chat.update` on the acknowledgement, so you see one message change instead of two bubbles
5. any further parts go out with `chat.postMessage` in the same thread, in order
6. the row flips to `delivered`. if nothing comes back before the timeout, the acknowledgement gets edited to say there was no answer and the row flips to `expired`

duplicates and stale replies are dropped instead of posted.

**owner actions** ([`src/actions.js`](src/actions.js))

anything beyond replying goes through a separate path that checks the owner id before every action. the code has actions for conversations, chat, reactions, files, pins, bookmarks, usergroups, users, emoji, reminders, dnd, team and canvases, plus search when a user token is set up. chatting never gets there.

this is what the code does when its running. whether the bot is live right now is a different question.

## steps to test

pick one. heads up, neither route has been tested yet so expect some rough edges.

**setup instinct urself**

1. get instinct set up for yourself
2. connect your slack
3. add nectic to a channel and mention it, or dm it
4. see what comes back in the thread

**just test it out**

go to [#C0CSV2UB9AL](https://slack.com/app_redirect?channel=C0CSV2UB9AL) and say something to it. you need access to the workspace for the link to open. its also the demo link for the phantom project so you get two things in one.

---

100% ai
