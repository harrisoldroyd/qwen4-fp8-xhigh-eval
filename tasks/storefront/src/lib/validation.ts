import type { Address } from '../api/types';

export type AddressErrors = Partial<Record<keyof Address, string>>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateAddress(address: Address): AddressErrors {
  const errors: AddressErrors = {};
  if (!address.fullName.trim()) {
    errors.fullName = 'Full name is required';
  }
  if (!address.email.trim()) {
    errors.email = 'Email is required';
  } else if (!EMAIL_PATTERN.test(address.email.trim())) {
    errors.email = 'Enter a valid email address';
  }
  if (!address.street.trim()) {
    errors.street = 'Street address is required';
  }
  if (!address.city.trim()) {
    errors.city = 'City is required';
  }
  if (!address.postcode.trim()) {
    errors.postcode = 'Postcode is required';
  }
  if (!address.country.trim()) {
    errors.country = 'Select a country';
  }
  return errors;
}
