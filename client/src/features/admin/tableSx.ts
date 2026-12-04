// Style for the wrapper around an admin <table> (modern-web-guidance `responsive-table`), in the ledger look: no card around it, cells start at the
// left edge, rows split by hairlines (the theme draws the 1.5px ink rule under the head). A real table when there is room, and one ruled block per
// row when the wrapper is narrower than 600px. A container query (not a media query) decides, so it follows the space the table really gets beside
// the rail. In block mode the column headers are hidden and each cell shows its header from data-label instead.
export const tableWrapperSx = {
  containerType: 'inline-size',
  overflowX: 'auto',
  '& .MuiTableCell-root': { pl: 0, pr: 1.75 },
  '& .MuiTableCell-head': { whiteSpace: 'nowrap' },
  '@container (width < 600px)': {
    '& table, & caption, & tbody, & tr, & th, & td': { display: 'block', width: '100%' },
    '& thead': { display: 'none' },
    '& tr': { py: 1, borderBottom: 1, borderColor: 'rule' },
    '& .MuiTableCell-root': { borderBottom: 'none', py: 0.5, px: 0 },
    '& td[data-label]::before': { content: 'attr(data-label) ": "', color: 'ink3', fontSize: '0.8125rem' },
  },
} as const;
