/*
 * edit-cross-review-yelp — target harvest
 *
 * Public, unauthenticated, no proxy. Paste into the DevTools console of a plain
 * local Chrome on any https://www.yelp.com page (no login needed).
 *
 * Returns the review encids of a business split by bucket:
 *   notRecommendedReviews  -> filtered by the classifier, still live, edit = one re-roll
 *   adminRemovedReviews    -> already removed by Yelp, an edit usually 500s
 * plus text, rating and created date so you can pick a fresh, non-empty review.
 *
 * Set ALIAS to the business slug (or its business encid). Slug comes from the
 * /biz/<slug> URL. Paginate with nrrAfter / removedAfter (cursor = last edge cursor).
 */

(async () => {
  const ALIAS = 'saved-by-the-bagel-dallas';

  const r = await fetch('/gql/batch', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'content-type': 'application/json',
      'x-apollo-operation-name': 'NotRecommendedReviewsPageData'
    },
    body: JSON.stringify([{
      operationName: 'NotRecommendedReviewsPageData',
      variables: {
        businessEncidOrAlias: ALIAS,
        nrrFirst: 100, nrrAfter: null,
        removedFirst: 100, removedAfter: null
      },
      extensions: {
        operationType: 'query',
        documentId: 'b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e'
      }
    }])
  });

  const j = await r.json();
  const b = j?.[0]?.data?.businessByEncidOrAlias;
  if (!b) { console.warn('no data', r.status, j); return; }

  const pick = (conn) => (conn?.edges || []).map(({ node: n }) => ({
    encid: n.encid,
    rating: n.rating,
    created: n.createdAt?.localDateTimeForBusiness,
    len: n.text?.full?.length || 0,
    author: n.user?.marketingName,
    text: n.text?.full
  }));

  const nr = pick(b.notRecommendedReviews);
  const rm = pick(b.adminRemovedReviews);

  console.table(nr.map(({ text, ...rest }) => rest));
  console.log('not recommended:', b.notRecommendedReviews?.totalCount, '| admin removed:', b.adminRemovedReviews?.totalCount);

  // newest first, with body — copy what you need before editing
  console.log(nr.sort((a, b2) => (b2.created || '').localeCompare(a.created || '')));
})();
