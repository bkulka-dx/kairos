---
name: eli5
description: Break a ticket, question or topic down very simply for someone brand new to the team, step by step, ending with a message to send the customer. Use when the user types /eli5 [subject] or asks for a beginner explanation.
argument-hint: "[subject: ticket, question, error, or topic]"
---

# /eli5 [subject]

The user is brand new to the team. Explain the subject ($ARGUMENTS, or the ticket or thread in context) so simply that they understand it and can explain it to the customer themselves.

## Steps

1. **Gather the facts first.** Read the ticket, thread, docs or code the subject points to. Don't explain from guesses; if something can't be confirmed, say so.
2. **The one-line answer.** Start with the bottom line in one plain sentence.
3. **Each concept, one at a time.** List every term, product, system or idea the answer depends on. For each one:
   - What it is, in plain words (no jargon, or define it right away)
   - A short everyday analogy
   - Why it matters here
   Order them so each builds on the one before.
4. **Each question, one at a time.** Pull out every question in the subject (the customer's and the hidden ones). Answer each simply, pointing back to the concepts above.
5. **The train of thought.** Walk from "what the customer saw" to "why it happens" to "what to do", as numbered steps where each follows from the last. This is the reasoning the user should be able to repeat out loud.
6. **Check yourself.** List 2–3 short questions the user should be able to answer now, with the answers hidden in a collapsible section or listed after.
7. **Suggested customer message.** A ready-to-send reply: friendly, plain, no internal jargon or internal links, saying what's happening, why, and the next step. Mark anything unconfirmed as [confirm: …].
8. **Sources.** Link what you used.

## Style
- Short sentences, plain words, define every acronym.
- Teach, don't just answer: the goal is that they could handle the next similar ticket alone.
- Be honest about uncertainty; never pad the customer message with guesses.
