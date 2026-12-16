import {
  groupChatDisplayMessages,
  isActiveTurnWorkDisplayGroup,
} from '@baguette/shared/chat-display-groups.js';

function collapseThinkingTokens(messages) {
  const result = [];
  for (const msg of messages) {
    if (msg.type === 'system' && msg.subtype === 'thinking_tokens') {
      const last = result[result.length - 1];
      if (last?.type === 'system' && last?.subtype === 'thinking_tokens') {
        result[result.length - 1] = msg;
      } else {
        result.push(msg);
      }
    } else {
      result.push(msg);
    }
  }
  return result;
}

export function buildChatDisplay(messages) {
  const displayMessages = collapseThinkingTokens(messages || []);
  return {
    displayMessages,
    chatDisplayItems: groupChatDisplayMessages(displayMessages),
  };
}

function trailingWorkDisplayIndex(chatDisplayItems) {
  for (let i = chatDisplayItems.length - 1; i >= 0; i--) {
    if (chatDisplayItems[i].kind === 'work') return i;
  }
  return -1;
}

export function activeTurnWorkIndex(chatDisplayItems) {
  const trailing = trailingWorkDisplayIndex(chatDisplayItems);
  if (trailing < 0) return -1;
  if (!isActiveTurnWorkDisplayGroup(chatDisplayItems, trailing)) return -1;
  return trailing;
}
