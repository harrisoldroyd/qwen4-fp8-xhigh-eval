import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import type { Review } from '../api/types';
import { normalizeExternalUrl } from '../lib/links';

interface ReviewFormProps {
  productId: string;
  onSubmitted: (review: Review) => void;
}

export function ReviewForm({ productId, onSubmitted }: ReviewFormProps) {
  const [author, setAuthor] = useState('');
  const [rating, setRating] = useState(5);
  const [body, setBody] = useState('');
  const [website, setWebsite] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    setAuthor('');
    setRating(5);
    setBody('');
    setWebsite('');
    setError(null);
    setPreview(false);
  }, [productId]);

  const previewHref = normalizeExternalUrl(website);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const review = await api.addReview(productId, { author, rating, body, website });
      setAuthor('');
      setBody('');
      setWebsite('');
      setRating(5);
      setPreview(false);
      onSubmitted(review);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save your review.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="review-form" onSubmit={handleSubmit}>
      <h3>Write a review</h3>
      <div className="review-form-row">
        <label className="field">
          <span>Your name</span>
          <input value={author} onChange={(event) => setAuthor(event.target.value)} required />
        </label>
        <label className="field">
          <span>Rating</span>
          <select value={rating} onChange={(event) => setRating(Number(event.target.value))}>
            {[5, 4, 3, 2, 1].map((value) => (
              <option key={value} value={value}>
                {value} {value === 1 ? 'star' : 'stars'}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>Your review</span>
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={4}
          required
        />
      </label>
      <label className="field">
        <span>Photo or project link (optional)</span>
        <input
          type="text"
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
          placeholder="example.com/photos/mug"
        />
      </label>
      <div className="review-form-row">
        <button
          type="button"
          className="button"
          onClick={() => setPreview((current) => !current)}
        >
          {preview ? 'Hide preview' : 'Preview review'}
        </button>
      </div>
      {preview ? (
        <div className="review-body" data-testid="review-preview">
          <p>{body}</p>
          {previewHref ? (
            <a href={previewHref} target="_blank" rel="noopener noreferrer">
              View reviewer link
            </a>
          ) : null}
        </div>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      <button type="submit" className="button" disabled={submitting}>
        {submitting ? 'Saving…' : 'Submit review'}
      </button>
    </form>
  );
}
