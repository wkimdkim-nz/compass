import { api } from "../../app/api";

/** The wire shape of the availability read (README, "The API"). */
export type AiAvailability = {
  /** False when the API has no Claude key: the feature is off for everyone. */
  configured: boolean;
  /** Whether the Ticker lookup resolves the Company on the server. */
  eligible: boolean;
  dailyLimit: number;
  /** The caller's requests left today. */
  remaining: number;
  /** The next UTC midnight, as an ISO moment. */
  resetsAt: string;
};

export const aiApi = api.injectEndpoints({
  endpoints: (build) => ({
    /** Per user: the count left is the caller's own, so signing in as someone else re-fetches it. */
    getAiAvailability: build.query<AiAvailability, string>({
      query: (ticker) => `/ai/${encodeURIComponent(ticker)}/availability`,
      providesTags: ["AiUsage"],
    }),
  }),
});

export const { useGetAiAvailabilityQuery } = aiApi;
