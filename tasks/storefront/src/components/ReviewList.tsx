import type { Review } from '../api/types';
import { formatDate } from '../lib/format';
import { normalizeExternalUrl } from '../lib/links';

export function ReviewList({ reviews }: { reviews: Review[] }) {
  if (reviews.length === 0) {
    return <p className="muted">No reviews yet. Be the first to write one.</p>;
  }
  return (
    <ul className="review-list">
      {reviews.map((review) => {
        const href = normalizeExternalUrl(review.website);
        return (
          <li key={review.id} className="review" data-testid="review">
            <div className="review-heading">
              <strong>{review.author}</strong>
              <span aria-label={`${review.rating} out of 5 stars`}>
                {'★'.repeat(review.rating)}
                <span className="muted">{'☆'.repeat(5 - review.rating)}</span>
              </span>
              <time dateTime={review.createdAt}>{formatDate(review.createdAt)}</time>
            </div>
            <div className="review-body">{review.body}</div>
            {href ? (
              <p className="review-link">
                <a href={href} target="_blank" rel="noopener noreferrer">
                  View reviewer link
                </a>
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
