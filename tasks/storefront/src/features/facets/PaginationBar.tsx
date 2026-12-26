interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  startOffset: number;
  endOffset: number;
  onPageChange: (nextPage: number) => void;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  startOffset,
  endOffset,
  onPageChange,
}: PaginationBarProps) {
  if (totalPages <= 1) {
    return null;
  }

  const pageNumbers = Array.from({ length: totalPages }, (_, idx) => idx + 1);

  return (
    <nav className="pagination-bar" aria-label="Catalogue pagination" data-testid="pagination-bar">
      <p className="muted small" data-testid="pagination-summary">
        Showing {startOffset}–{endOffset} of {totalItems} pieces
      </p>
      <div className="pagination-controls">
        <button
          type="button"
          className="button pagination-btn"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          Previous
        </button>
        {pageNumbers.map((num) => (
          <button
            key={num}
            type="button"
            className={num === page ? 'button primary pagination-btn' : 'button pagination-btn'}
            aria-current={num === page ? 'page' : undefined}
            onClick={() => onPageChange(num)}
          >
            {num}
          </button>
        ))}
        <button
          type="button"
          className="button pagination-btn"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Next
        </button>
      </div>
    </nav>
  );
}
