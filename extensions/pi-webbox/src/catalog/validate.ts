/**
 * The response boundary for every provider, built-in or user-authored.
 * Providers return unchecked values; tools and the fetch engine validate once
 * before treating a response as successful.
 */

import { isRecord } from "#src/support/values.ts";

import type { AnswerResponse, FetchItemOutcome, FetchResponse, SearchResponse } from "./types.ts";

function invalidAnswer(providerName: string, where: string): Error {
  return new Error(`Provider "${providerName}" returned an invalid answer response (${where})`);
}

/**
 * Rejects an answer the tool cannot render.
 *
 * @param providerName - The provider that answered, for the message.
 * @param response - What the provider returned.
 * @returns A validated copy of the response.
 */
export function validateAnswerResponse(providerName: string, response: unknown): AnswerResponse {
  if (!isRecord(response)) throw invalidAnswer(providerName, "expected an object");
  const { answer, citations } = response;
  if (typeof answer !== "string") throw invalidAnswer(providerName, "answer is not a string");
  if (!Array.isArray(citations)) {
    throw invalidAnswer(providerName, "citations is not an array");
  }
  const validated: AnswerResponse["citations"] = [];
  const seenUrls = new Set<string>();
  for (const [index, citation] of citations.entries()) {
    if (!isRecord(citation)) {
      throw invalidAnswer(providerName, `citations[${index}] is not an object`);
    }
    const { url, title } = citation;
    if (typeof url !== "string") {
      throw invalidAnswer(providerName, `citations[${index}].url is not a string`);
    }
    if (url.trim() === "") {
      throw invalidAnswer(providerName, `citations[${index}].url is empty`);
    }
    if (title !== undefined && typeof title !== "string") {
      throw invalidAnswer(providerName, `citations[${index}].title is not a string`);
    }
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    validated.push(title === undefined ? { url } : { url, title });
  }
  return { ...response, answer, citations: validated };
}

function invalidSearch(providerName: string, where: string): Error {
  return new Error(`Provider "${providerName}" returned an invalid search response (${where})`);
}

/**
 * Rejects a search result the tools cannot render.
 *
 * When `maxResults` is set, only the first that many results are validated and
 * returned; trailing rows the caller would discard cannot fail the call.
 *
 * @param providerName - The provider that answered, for the message.
 * @param response - What the provider returned.
 * @param maxResults - Optional result limit to validate and keep.
 * @returns A validated copy of the response.
 */
export function validateSearchResponse(
  providerName: string,
  response: unknown,
  maxResults?: number,
): SearchResponse {
  if (!isRecord(response)) throw invalidSearch(providerName, "expected an object");
  const { results } = response;
  if (!Array.isArray(results)) throw invalidSearch(providerName, "results is not an array");
  const kept = maxResults === undefined ? results : results.slice(0, maxResults);
  const validated: SearchResponse["results"] = [];
  for (const [index, result] of kept.entries()) {
    if (!isRecord(result)) {
      throw invalidSearch(providerName, `results[${index}] is not an object`);
    }
    const { title, url, snippet } = result;
    if (typeof title !== "string") {
      throw invalidSearch(providerName, `results[${index}].title is not a string`);
    }
    if (typeof url !== "string") {
      throw invalidSearch(providerName, `results[${index}].url is not a string`);
    }
    if (typeof snippet !== "string") {
      throw invalidSearch(providerName, `results[${index}].snippet is not a string`);
    }
    validated.push({ title, url, snippet });
  }
  return { ...response, results: validated };
}

function invalidFetchResponse(providerName: string, where: string): Error {
  return new Error(`Provider "${providerName}" returned an invalid fetch response (${where})`);
}

/**
 * Rejects a fetch result the tools cannot render.
 *
 * @param providerName - The provider that answered, for the message.
 * @param response - What the provider returned.
 * @returns A validated copy of the response.
 */
export function validateFetchResponse(providerName: string, response: unknown): FetchResponse {
  if (!isRecord(response)) throw invalidFetchResponse(providerName, "expected an object");
  const {
    text,
    title,
    contentType,
    contentLength,
    originalContentType,
    pageCount,
    finalUrl,
    binary,
  } = response;
  if (typeof text !== "string") throw invalidFetchResponse(providerName, "text is not a string");
  if (title !== undefined && typeof title !== "string") {
    throw invalidFetchResponse(providerName, "title is not a string");
  }
  if (contentType !== undefined && typeof contentType !== "string") {
    throw invalidFetchResponse(providerName, "contentType is not a string");
  }
  if (contentLength !== undefined && typeof contentLength !== "number") {
    throw invalidFetchResponse(providerName, "contentLength is not a number");
  }
  if (originalContentType !== undefined && typeof originalContentType !== "string") {
    throw invalidFetchResponse(providerName, "originalContentType is not a string");
  }
  if (pageCount !== undefined && typeof pageCount !== "number") {
    throw invalidFetchResponse(providerName, "pageCount is not a number");
  }
  if (finalUrl !== undefined && typeof finalUrl !== "string") {
    throw invalidFetchResponse(providerName, "finalUrl is not a string");
  }
  let validatedBinary: FetchResponse["binary"];
  if (binary !== undefined) {
    if (!isRecord(binary)) throw invalidFetchResponse(providerName, "binary is not an object");
    const bytes = binary.bytes;
    if (!(bytes instanceof Uint8Array)) {
      throw invalidFetchResponse(providerName, "binary.bytes is not a Uint8Array");
    }
    const extension = binary.extension;
    if (typeof extension !== "string") {
      throw invalidFetchResponse(providerName, "binary.extension is not a string");
    }
    validatedBinary = { bytes, extension };
  }
  const validated: FetchResponse = { ...response, text };
  if (title !== undefined) validated.title = title;
  if (contentType !== undefined) validated.contentType = contentType;
  if (contentLength !== undefined) validated.contentLength = contentLength;
  if (originalContentType !== undefined) validated.originalContentType = originalContentType;
  if (pageCount !== undefined) validated.pageCount = pageCount;
  if (finalUrl !== undefined) validated.finalUrl = finalUrl;
  if (validatedBinary !== undefined) {
    validated.binary = validatedBinary;
  }
  return validated;
}

function invalidFetchOutcomes(providerName: string, where: string): Error {
  return new Error(`Provider "${providerName}" returned invalid fetch outcomes (${where})`);
}

/**
 * Rejects malformed fetch outcome envelopes. URL coverage and uniqueness are
 * checked by the fetch engine against the requested batch.
 *
 * @param providerName - The provider that answered, for the message.
 * @param outcomes - What the provider returned.
 * @returns A validated copy of the outcomes.
 */
export function validateFetchOutcomes(
  providerName: string,
  outcomes: unknown,
): readonly FetchItemOutcome[] {
  if (!Array.isArray(outcomes)) {
    throw invalidFetchOutcomes(providerName, "expected an array");
  }
  const validated: FetchItemOutcome[] = [];
  for (const [index, outcome] of outcomes.entries()) {
    if (!isRecord(outcome)) {
      throw invalidFetchOutcomes(providerName, `outcomes[${index}] is not an object`);
    }
    const { ok, url } = outcome;
    if (typeof url !== "string") {
      throw invalidFetchOutcomes(providerName, `outcomes[${index}].url is not a string`);
    }
    if (ok === true) {
      if (!("response" in outcome)) {
        throw invalidFetchOutcomes(providerName, `outcomes[${index}].response is missing`);
      }
      validated.push({
        ok: true,
        url,
        response: validateFetchResponse(providerName, outcome.response),
      });
    } else if (ok === false) {
      if (!Object.hasOwn(outcome, "error")) {
        throw invalidFetchOutcomes(providerName, `outcomes[${index}].error is missing`);
      }
      validated.push({ ok: false, url, error: outcome.error });
    } else {
      throw invalidFetchOutcomes(providerName, `outcomes[${index}].ok is not a boolean`);
    }
  }
  return validated;
}
