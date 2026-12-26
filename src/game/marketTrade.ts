// Completing a Black Market trade or post without ever calling a finished one a failure.
//
// The server settles a trade once per operation id: sending the same request again returns
// the stored result and moves nothing. So when the reply is lost (a dropped connection, a
// gateway error) the right move is to ask again with the SAME id. Giving up instead told a
// buyer whose gold was already gone that "that trade is no longer available", which reads as
// being charged for nothing.
import { ApiError } from "../net/api";

export interface MarketTradeSteps<T> {
  /** Send the trade. Must reuse one operation id on every call. */
  send: () => Promise<T>;
  /** Take on the server's balance and roster. */
  adopt: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

const ATTEMPTS = 4;

/** After a lost reply, these can be the first send still committing: ask once more. */
const MAY_BE_OURS = ["state_conflict", "order_closed"];

/** True when the server may have settled the trade without our hearing about it. */
const replyLost = (error: ApiError) => error.status === 0 || [500, 502, 503, 504].includes(error.status);

export async function completeMarketTrade<T>({ send, adopt, wait }: MarketTradeSteps<T>): Promise<T> {
  let unanswered = false;
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await send();
      // The trade is done. A failure to refresh afterwards is a stale screen, not a failed
      // trade, and the next sync puts it right.
      await adopt().catch(() => {});
      return result;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const lost = replyLost(error);
      unanswered ||= lost;
      // counterparty_busy: the other player is mid-save. It clears by itself.
      const maybeOurs = unanswered && MAY_BE_OURS.includes(error.code);
      if ((lost || maybeOurs || error.code === "counterparty_busy") && attempt < ATTEMPTS - 1) {
        await wait((lost || maybeOurs ? 600 : 150) * (attempt + 1));
        continue;
      }
      if (!unanswered) throw error;
      // Show the player whatever the server now holds before saying we could not tell.
      await adopt().catch(() => {});
      throw new Error("market_unconfirmed");
    }
  }
}
