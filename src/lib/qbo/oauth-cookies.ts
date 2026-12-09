/** Name of the HttpOnly cookie carrying the OAuth nonce (audit #23). The
 *  callback requires it to match the nonce inside the signed state, binding the
 *  finisher to the session that initiated the flow. */
export const QBO_NONCE_COOKIE = "qbo_oauth_nonce";
