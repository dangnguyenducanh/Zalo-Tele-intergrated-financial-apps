// Text for screen readers only: it takes no room and is not drawn (the usual clip pattern; it still counts in an accessible name).
export const visuallyHidden = { position: 'absolute', width: '1px', height: '1px', margin: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;
