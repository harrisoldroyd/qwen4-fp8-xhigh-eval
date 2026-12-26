import type { ChangeEvent } from 'react';
import type { Address } from '../api/types';
import type { AddressErrors } from '../lib/validation';
import { SHIPPING_COUNTRIES } from '../lib/countries';

interface AddressFormProps {
  value: Address;
  onChange: (address: Address) => void;
  errors: AddressErrors;
}

export function AddressForm({ value, onChange, errors }: AddressFormProps) {
  function update<K extends keyof Address>(field: K) {
    return (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      onChange({ ...value, [field]: event.target.value });
    };
  }

  return (
    <div className="address-form">
      <div className="form-grid">
        <label className="field">
          <span>Full name</span>
          <input value={value.fullName} onChange={update('fullName')} autoComplete="name" />
          {errors.fullName ? <small className="field-error">{errors.fullName}</small> : null}
        </label>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={value.email}
            onChange={update('email')}
            autoComplete="email"
          />
          {errors.email ? <small className="field-error">{errors.email}</small> : null}
        </label>
        <label className="field wide">
          <span>Street address</span>
          <input value={value.street} onChange={update('street')} autoComplete="street-address" />
          {errors.street ? <small className="field-error">{errors.street}</small> : null}
        </label>
        <label className="field">
          <span>City</span>
          <input value={value.city} onChange={update('city')} autoComplete="address-level2" />
          {errors.city ? <small className="field-error">{errors.city}</small> : null}
        </label>
        <label className="field">
          <span>Region</span>
          <input value={value.region} onChange={update('region')} autoComplete="address-level1" />
        </label>
        <label className="field">
          <span>Postcode</span>
          <input
            value={value.postcode}
            onChange={update('postcode')}
            autoComplete="postal-code"
          />
          {errors.postcode ? <small className="field-error">{errors.postcode}</small> : null}
        </label>
        <label className="field">
          <span>Country</span>
          <select value={value.country} onChange={update('country')} autoComplete="country">
            {SHIPPING_COUNTRIES.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </select>
          {errors.country ? <small className="field-error">{errors.country}</small> : null}
        </label>
      </div>
    </div>
  );
}
