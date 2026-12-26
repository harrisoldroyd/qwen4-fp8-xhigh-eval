import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { Review } from '../api/types';
import { ReviewForm } from './ReviewForm';
import { ReviewList } from './ReviewList';

interface ProductReviewsProps {
  productId: string;
}

export function ProductReviews({ productId }: ProductReviewsProps) {
  const [reviews, setReviews] = useState<Review[]>([]);

  useEffect(() => {
    api
      .listReviews(productId)
      .then((nextReviews) => {
        setReviews(nextReviews);
      })
      .catch(() => {
        setReviews([]);
      });
  }, [productId]);

  return (
    <section className="reviews">
      <div className="section-heading">
        <h2>Reviews</h2>
        <span className="muted">{reviews.length} total</span>
      </div>
      <ReviewList reviews={reviews} />
      <ReviewForm
        productId={productId}
        onSubmitted={(review) => setReviews((current) => [review, ...current])}
      />
    </section>
  );
}
