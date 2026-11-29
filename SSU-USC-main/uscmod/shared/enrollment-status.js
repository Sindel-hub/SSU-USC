
const labels = {
  unverified: 'Unverified',
  pending: 'Pending review',
  verified: 'Verified',
  resubmit: 'Resubmission required',
  rejected: 'Rejected',
  expired: 'Expired'
};

export function enrollmentStatusLabel(status) {
  return labels[status] || 'Status unavailable';
}

export function canUploadEnrollment({ status, term }) {
  return Boolean(term) && ['unverified', 'expired', 'resubmit'].includes(status);
}
