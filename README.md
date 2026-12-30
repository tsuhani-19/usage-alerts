# Usage Alerts for Claude Code

See how much of your Claude limits is used, how much is left, and when they reset. Get an alert before you run out, and let your group know too.

```
5h ███░░░░░░░ 30% used, 70% left, resets in 2h 29m   Week █░░░░░░░░░ 10% used, 90% left, resets in 4d 15h
```

- **Usage bar** above the message box, for the 5-hour and weekly limits
- **Alerts** at 50, 75, 90 and 100%, or the levels you choose, and when a limit resets
- **Group chat** on Slack, Discord or Telegram, so everyone sees each person's alerts
- **Daily summary** every morning and evening, at 9 AM and 6 PM or the times you choose
- **Your own message**, added to every alert you send to the group, or typed when you share

## Install

You need Claude Code 2.1.326 or later and a Claude subscription. In Claude Code, run:

```
/plugin install usage-alerts --marketplace tsuhani-19/usage-alerts
```

Fill in your name and, if you want group alerts, the group chat link. If the questions don't appear, or to change an answer later, run `/plugin configure usage-alerts@usage-alerts`. Then restart Claude Code and run `/usage-alerts test` to check it works.

### Get a group chat link

One person makes it, and everyone in the group uses the same one. Anyone who has the link can post to the group, so share it privately.

- **Slack:** create an app at api.slack.com/apps, turn on Incoming Webhooks, add one to your channel and copy its link.
- **Discord:** in your server, open Server Settings, Integrations, Webhooks, then New Webhook and copy its link.
- **Telegram:** message @BotFather to make a bot, and add the bot to your group. Paste the bot token as the group chat link, and fill in the group's ID too.

## Commands

| Command | What it does |
|---|---|
| `/usage-alerts` | Shows your usage and settings |
| `/usage-alerts share` | Posts your usage to the group now |
| `/usage-alerts share <message>` | Posts your usage with a message, such as `/usage-alerts share Big task running until 5 PM` |
| `/usage-alerts test` | Sends a test alert |

## Good to know

- Each person needs their own Claude account and installs the plugin themselves. Anthropic's terms don't allow sharing one login.
- Usage comes from Claude Code, so it updates while Claude Code is open. If it's closed when a limit resets, the reset message comes when you next open it, or not at all if it's old news.
- The daily summary shows the latest figures Claude Code has. If it's closed at that time, the summary goes out when you open it within the next 4 hours. To stop it, set **Daily summary times** to `off`.
- API key accounts have no plan limits, so there is nothing to show.

## Privacy

The plugin reads only your limit percentages and reset times. It never reads your prompts, code or login. If you connect a group, it sends the name you chose, any message you add, those percentages and the reset times to that chat, and nothing to anyone else. Claude Code keeps the link in its credential store.

## Develop

`npm test` runs the tests with Node 20 or later. `claude plugin validate --strict plugins/usage-alerts` checks the plugin.
