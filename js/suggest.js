// Rule-based reply ideas based on the other person's latest message.
// Text in [brackets] is for the user to fill in.
(function (global) {
  "use strict";

  // ['’]: iPhones type a curly apostrophe.
  const WHAT_ARE_YOU_DOING = /\b(wyd|what are (you|u) (doing|up to)|what(['’]?s| is) up|wassup|sup)\b|干嘛|干什么|做什么|忙什么|忙啥/i;
  const HOW_ARE_YOU =
    /\b(how are (you|u)|how(['’]?s| is) (your|ur) (day|night|week|weekend)|hbu|wbu|how (you|u) doing)\b|你(呢|还好吗|怎么样)|最近(好吗|怎么样|还好吗)|今天(过得)?怎么样/i;

  const REPLY_TEMPLATES = {
    whatAreYouDoing: [
      ["Casual", "Not much, just [what you're doing]. Wbu?"],
      ["Playful", "Thinking about what to text you back 😏 jk, [what you're doing]. You?"],
      ["Sincere", "Just [what you're doing]! How's your day going?"],
    ],
    howAreYou: [
      ["Casual", "Pretty good! [one detail from your day]. How about you?"],
      ["Playful", "Better now that you texted 😌 [one detail from your day]. You?"],
      ["Sincere", "Honestly [how you really feel], thanks for asking. How are you doing?"],
    ],
    plans: [
      ["Excited", "Yes!! I'm down 😊 What time works for you?"],
      ["Chill", "Sounds fun, I'm in. [day/time] work?"],
      ["Counter-offer", "I can't [that day], but how about [another day]? I really want to."],
    ],
    question: [
      ["Direct", "[your answer]. What about you?"],
      ["Playful", "Hmm good question 🤔 [your answer]... why do you ask? 👀"],
      ["Sincere", "Honestly? [your answer]. I'd love to hear yours too."],
    ],
    affection: [
      ["Flirty", "Stop, you're making me blush 😳"],
      ["Sweet", "Aww that honestly made my day 🥹"],
      ["Playful", "Says you 😏"],
    ],
    upset: [
      ["Caring", "Oh no, what happened? Are you okay?"],
      ["Supportive", "That really sucks, I'm sorry. Want to talk about it?"],
      ["Distracting", "Sending hugs 🫂 Want me to distract you with something dumb?"],
    ],
    noncommittal: [
      ["Chill", "No pressure! Just let me know 😊"],
      ["Confident", "Sounds good, I'll plan on [day] unless something comes up"],
      ["Give space", "(Leave it here. If they want to, they'll follow up.)"],
    ],
    dry: [
      ["New topic", "Okay random question: [fun question, e.g. 'what's the best thing you ate this week?']"],
      ["Share first", "Guess what happened to me today 😭 [short story]"],
      ["Give space", "(Maybe don't reply right away. Let them bring the energy next.)"],
    ],
    laughing: [
      ["Playful", "Glad I could make you laugh 😌 [keep the joke going]"],
      ["Curious", "Okay but for real, [follow-up question about the topic]?"],
      ["Chill", "Lmao ikr. Anyway, [new topic or question]?"],
    ],
    general: [
      ["Curious", "Wait really? Tell me more about [what they mentioned]!"],
      ["Relatable", "Omg same, [your related experience]. What made you [their topic]?"],
      ["Warm", "That's so [fun/cool/interesting]! [question about what they said]?"],
    ],
  };

  const WHY = {
    whatAreYouDoing: "They asked what you're up to. Answer, then hand the conversation back.",
    howAreYou: "They asked how you are. Share something real so they have something to reply to.",
    plans: "They're making plans, which is a strong interest signal. Respond clearly and suggest a time.",
    question: "They asked you a question. Answer it, then ask one back to keep it going.",
    affection: "They said something sweet. Match their energy.",
    upset: "They seem upset. Lead with care before anything else.",
    noncommittal: "They gave a noncommittal answer. Keep it light and don't push; see if they follow up.",
    dry: "Their last reply was low-effort. Change the topic or give them space instead of pushing.",
    laughing: "They're having fun. Build on the moment.",
    general: "Show interest in what they said and ask a follow-up question.",
  };

  function classifyMessage(message) {
    if (message.sentiment === "negative") return "upset";
    if (message.noncommittal) return "noncommittal";
    if (message.makesPlans) return "plans";
    if (WHAT_ARE_YOU_DOING.test(message.text)) return "whatAreYouDoing";
    if (HOW_ARE_YOU.test(message.text)) return "howAreYou";
    if (message.isQuestion) return "question";
    if (message.showsAffection) return "affection";
    if (message.isDry) return "dry";
    if (message.laughs) return "laughing";
    return "general";
  }

  function suggestReplies(analysis, myName) {
    const messages = analysis.messages;
    const lastMessage = messages[messages.length - 1];
    const theirLastMessage = [...messages].reverse().find((message) => message.sender !== myName);

    if (!theirLastMessage) {
      return { situation: "Only your messages were found, so there's nothing to reply to yet.", suggestions: [] };
    }

    const them = analysis.people.find((person) => person.name === theirLastMessage.sender);
    const lengthTip = `Keep it around ${Math.max(3, Math.round(them.averageWords))} words to match ${them.name}'s energy.`;

    if (lastMessage.sender === myName) {
      const waitTip =
        them.score < 40
          ? `${them.name}'s effort has been low, so wait for them to reach out before sending more.`
          : `Give ${them.name} some time to reply before texting again.`;
      return {
        situation: `You sent the last message, so the ball is in ${them.name}'s court. ${waitTip}`,
        replyingTo: null,
        suggestions: [
          {
            tone: "If you follow up later",
            text: "Also, random but [fun question or something that reminded you of them]",
            why: "If you do text again, start something new instead of asking why they didn't reply.",
          },
        ],
      };
    }

    const category = classifyMessage(theirLastMessage);
    return {
      situation: `${WHY[category]} ${lengthTip}`,
      replyingTo: theirLastMessage,
      suggestions: REPLY_TEMPLATES[category].map(([tone, text]) => ({ tone, text })),
    };
  }

  const api = { suggestReplies, classifyMessage };
  global.ReplySuggester = api;
  if (typeof module !== "undefined") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
