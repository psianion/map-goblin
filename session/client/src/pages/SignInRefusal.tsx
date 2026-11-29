import type { ReactNode } from 'react';
import type { SignInRefusal } from '../session/discordSignIn';

/** A refused Discord sign-in, in words: a title, why in one sentence, and the way forward. */
export interface RefusalWords {
  title: string;
  why: ReactNode;
  next: string;
}

const bold = (name?: string) => <strong className="font-medium text-text">{name ?? 'that account'}</strong>;

/** A player's refusal on the join page. `guildName`: the campaign's Discord server, when known. */
export function playerRefusal(reason: SignInRefusal, who?: string, guildName?: string): RefusalWords {
  const account = who ?? 'that account';
  switch (reason) {
    case 'not-member':
    case 'not-the-dm':
      return {
        title: "You can't join this table yet",
        why: (
          <>
            You're signed in as {bold(who)}, but {account} isn't a member of this campaign's Discord server.
          </>
        ),
        next: `Ask your DM for an invite to ${guildName ?? 'the server'}, then try again. If your other Discord account is in the server, sign in with that one instead.`,
      };
    case 'banned':
      return {
        title: "You can't join this table",
        why: (
          <>
            You're signed in as {bold(who)}, and the DM has removed that account from this table.
          </>
        ),
        next: 'If you think that is a mistake, talk to your DM. To play with a different Discord account, sign in with that one.',
      };
    case 'expired':
      return {
        title: "Your sign-in didn't finish",
        why: 'The sign-in ran out of time before it finished.',
        next: 'Try again. It only takes a moment.',
      };
    case 'denied':
      return {
        title: "Your sign-in didn't finish",
        why: 'You chose Cancel on Discord, so nothing was shared.',
        next: 'To join, try again and choose Authorize.',
      };
    case 'unavailable':
      return {
        title: "Your sign-in didn't finish",
        why: "Discord didn't answer, so we couldn't check your account.",
        next: 'Wait a moment, then try again.',
      };
  }
}

/** The DM's refusal on the host page, where the admin pass is the other way in. */
export function dmRefusal(reason: SignInRefusal, who?: string): RefusalWords {
  const account = who ?? 'that account';
  switch (reason) {
    case 'not-the-dm':
      return {
        title: "That isn't the DM's Discord account",
        why: (
          <>
            You're signed in as {bold(who)}, but this campaign is run from a different Discord account.
          </>
        ),
        next: 'Open the table from Discord with the account you run the campaign from, or use the admin pass below.',
      };
    case 'not-member':
      return {
        title: "That isn't the DM's Discord account",
        why: (
          <>
            You're signed in as {bold(who)}, but {account} isn't a member of this campaign's Discord server.
          </>
        ),
        next: 'Open the table from Discord with the account you run the campaign from, or use the admin pass below.',
      };
    case 'banned':
      return {
        title: "You can't run this campaign",
        why: (
          <>
            You're signed in as {bold(who)}, and that account can't run this campaign.
          </>
        ),
        next: 'Use the admin pass below.',
      };
    case 'expired':
      return {
        title: "Your sign-in didn't finish",
        why: 'The sign-in ran out of time before it finished.',
        next: 'Open the table from Discord again, or use the admin pass below.',
      };
    case 'denied':
      return {
        title: "Your sign-in didn't finish",
        why: 'You chose Cancel on Discord, so nothing was shared.',
        next: 'Open the table from Discord again and choose Authorize, or use the admin pass below.',
      };
    case 'unavailable':
      return {
        title: "Your sign-in didn't finish",
        why: "Discord didn't answer, so we couldn't check your account.",
        next: 'Wait a moment and open the table from Discord again, or use the admin pass below.',
      };
  }
}
