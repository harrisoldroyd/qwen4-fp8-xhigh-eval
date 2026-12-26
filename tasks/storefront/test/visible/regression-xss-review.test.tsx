import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { ProductReviews } from '../../src/components/ProductReviews';
import { renderPlain } from '../helpers';

describe('regression d1: review bodies are rendered as text, not HTML', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('does not inject markup from a review body', async () => {
    renderPlain(<ProductReviews productId="aurora-mug" />);

    const form = document.querySelector('form.review-form') as HTMLFormElement;
    const author = form.querySelector('input') as HTMLInputElement;
    const body = form.querySelector('textarea') as HTMLTextAreaElement;

    function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
      const proto =
        el instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    setValue(author, 'attacker');
    setValue(body, '<img src=x onerror="window.__xssProbe=1">');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    // Wait for the submitted review to actually render in the list (aurora-mug
    // ships with two seeded reviews, so the new one makes three).
    await waitFor(() => {
      expect(document.querySelectorAll('.review-list .review').length).toBe(3);
    });

    // The newest review is prepended, so it is the first .review-body.
    const bodyEl = document.querySelector('.review-list .review-body') as HTMLElement;
    // The raw markup must appear as visible text, never as an element.
    expect(bodyEl.textContent).toBe('<img src=x onerror="window.__xssProbe=1">');
    expect(bodyEl.children.length).toBe(0);
    expect(bodyEl.innerHTML).not.toContain('<img');
    const probe = (window as unknown as Record<string, unknown>).__xssProbe;
    expect(probe).toBeUndefined();
  });
});
