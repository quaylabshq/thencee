---
name: thencee-share-selected
description: Explain how to share or update one selected session, memory, plan, instruction file, or skill from the user's computer with a Thencee team, and save new knowledge the user states in the conversation.
---

# Share a selected item

Use this workflow only when the user asks to share or update particular content. Reading project context or finishing a turn is not a sharing request.

This connection can't read files on the user's computer, so it can't share an item that exists only there. Call `get_profile` to confirm the account, and resolve the project ID with `list_projects`. Then:

- A session, memory, plan, instruction file or skill on the user's computer is shared from the Thencee app: the user chooses **Share with team…** on the item there. Tell the user which item and project you mean, and stop there.
- A browser link for a session on the user's computer is also made in the Thencee app, with **Create handoff link** on the session. That leaves Team sharing unchanged.
- If automatic Only me saving includes sessions, Thencee may already have saved this one in a connected project as an Only me item, which only the user can read.

Never claim that a tool here shared an item from the user's computer.

Knowledge the user states in this conversation is different: when they ask to save it, use `create_memory` as `thencee-operate` describes. That needs write access on the connection. Never save credentials or secrets.
