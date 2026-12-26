import { useEffect, useState } from 'react';
import type { Address } from '../../api/types';
import { addressesMatch, formatAddressLines } from './addressFormatter';

export interface SavedAddressEntry {
  id: string;
  label: string;
  isDefault: boolean;
  address: Address;
}

const ADDRESS_BOOK_PREFIX = 'northwind.addresses.';

const SEEDED_ACCOUNT_ADDRESSES: Record<string, SavedAddressEntry[]> = {
  'usr-ada': [
    {
      id: 'addr-ada-home',
      label: 'Bristol Studio',
      isDefault: true,
      address: {
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        street: '12 Rose Lane',
        city: 'Bristol',
        region: '',
        postcode: 'BS1 4TH',
        country: 'GB',
      },
    },
    {
      id: 'addr-ada-work',
      label: 'London Workshop',
      isDefault: false,
      address: {
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        street: '44 Clerkenwell Road',
        city: 'London',
        region: '',
        postcode: 'EC1M 5PS',
        country: 'GB',
      },
    },
  ],
  'usr-grace': [
    {
      id: 'addr-grace-home',
      label: 'New York Loft',
      isDefault: true,
      address: {
        fullName: 'Grace Hopper',
        email: 'grace@example.com',
        street: '88 Crosby Street',
        city: 'New York',
        region: 'NY',
        postcode: '10012',
        country: 'US',
      },
    },
  ],
};

function storageKey(userId: string | null | undefined): string {
  return `${ADDRESS_BOOK_PREFIX}${userId ?? 'guest'}`;
}

export function loadSavedAddresses(userId: string | null | undefined): SavedAddressEntry[] {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed as SavedAddressEntry[];
      }
    }
  } catch {
    // Fall back to seeded addresses.
  }
  if (userId && SEEDED_ACCOUNT_ADDRESSES[userId]) {
    return SEEDED_ACCOUNT_ADDRESSES[userId].map((entry) => ({
      ...entry,
      address: { ...entry.address },
    }));
  }
  return [];
}

export function saveAddresses(
  userId: string | null | undefined,
  entries: SavedAddressEntry[],
): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(entries));
  } catch {
    // Ignore storage failures.
  }
}

interface AddressBookProps {
  userId: string | null | undefined;
  currentAddress: Address;
  onSelectAddress: (address: Address) => void;
}

export function AddressBook({ userId, currentAddress, onSelectAddress }: AddressBookProps) {
  const [entries, setEntries] = useState<SavedAddressEntry[]>(() => loadSavedAddresses(userId));
  const [labelInput, setLabelInput] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setEntries(loadSavedAddresses(userId));
  }, [userId]);

  function updateEntries(next: SavedAddressEntry[]) {
    setEntries(next);
    saveAddresses(userId, next);
  }

  function handleSaveCurrent() {
    if (!currentAddress.fullName.trim() || !currentAddress.street.trim() || !currentAddress.city.trim()) {
      setFeedback('Fill in name, street and city before saving to your address book.');
      return;
    }
    if (entries.some((entry) => addressesMatch(entry.address, currentAddress))) {
      setFeedback('This address is already in your address book.');
      return;
    }
    const label = labelInput.trim() || `Saved address ${entries.length + 1}`;
    const entry: SavedAddressEntry = {
      id: `addr-${Date.now().toString(36)}-${entries.length + 1}`,
      label,
      isDefault: entries.length === 0,
      address: { ...currentAddress },
    };
    updateEntries([entry, ...entries]);
    setLabelInput('');
    setFeedback(`Saved "${label}" to your address book.`);
  }

  function handleSetDefault(id: string) {
    const next = entries.map((entry) => ({
      ...entry,
      isDefault: entry.id === id,
    }));
    updateEntries(next);
  }

  function handleDelete(id: string) {
    const remaining = entries.filter((entry) => entry.id !== id);
    if (remaining.length > 0 && !remaining.some((entry) => entry.isDefault)) {
      remaining[0] = { ...remaining[0], isDefault: true };
    }
    updateEntries(remaining);
  }

  return (
    <div className="address-book" data-testid="address-book">
      <div className="address-book-header">
        <h3>Saved addresses</h3>
        <span className="muted small">
          {entries.length} {entries.length === 1 ? 'saved' : 'saved'}
        </span>
      </div>

      {entries.length > 0 ? (
        <ul className="address-card-list">
          {entries.map((entry) => {
            const active = addressesMatch(entry.address, currentAddress);
            const lines = formatAddressLines(entry.address);
            return (
              <li
                key={entry.id}
                className={active ? 'address-card selected' : 'address-card'}
                data-testid={`saved-address-${entry.id}`}
              >
                <div className="address-card-meta">
                  <strong>{entry.label}</strong>
                  {entry.isDefault ? <span className="status-pill">Default</span> : null}
                </div>
                <p className="muted small">{lines.join(' · ')}</p>
                <div className="address-card-actions">
                  <button
                    type="button"
                    className="button small-btn"
                    onClick={() => {
                      onSelectAddress({ ...entry.address });
                      setFeedback(`Selected "${entry.label}".`);
                    }}
                  >
                    Use address
                  </button>
                  {!entry.isDefault ? (
                    <button
                      type="button"
                      className="link-button small"
                      onClick={() => handleSetDefault(entry.id)}
                    >
                      Make default
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="link-button danger small"
                    onClick={() => handleDelete(entry.id)}
                    aria-label={`Delete saved address ${entry.label}`}
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small">
          Save a delivery address after filling the form to reuse it on future orders.
        </p>
      )}

      <div className="address-save-row">
        <input
          type="text"
          aria-label="Address label"
          value={labelInput}
          onChange={(event) => setLabelInput(event.target.value)}
          placeholder="Label (e.g. Home, Studio)"
        />
        <button type="button" className="button small-btn" onClick={handleSaveCurrent}>
          Save current address
        </button>
      </div>
      {feedback ? (
        <p className="muted small" role="status">
          {feedback}
        </p>
      ) : null}
    </div>
  );
}
