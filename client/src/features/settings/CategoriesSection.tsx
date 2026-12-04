import { Alert, Box, Button, Chip, CircularProgress, IconButton, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Pencil from 'lucide-react/icons/pencil';
import Plus from 'lucide-react/icons/plus';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import ConfirmDialog from '@/components/ConfirmDialog';
import { categoryName, useDeleteCategoryMutation, useGetCategoriesQuery, type Category, type CategoryType } from '@/features/categories/categoriesApi';
import CategoryDialog from '@/features/categories/CategoryDialog';
import { apiErrorMessage } from '@/features/categories/helpers';
import { DEFAULT_COLOR } from '@/features/categories/icons';
import { rowSx } from './rowSx';
import Section from './Section';

const TYPES: CategoryType[] = ['expense', 'income'];
const SHOWN_KEYWORDS = 5; // the rest is "+N"

// Danh mục (docs/05 §5.7, was /categories): Chi | Thu, one ruled row per category with its colour, name and keyword chips.
// The pencil opens the dialog, which also holds Delete (the fallback category cannot be deleted).
export default function CategoriesSection() {
  const { t } = useTranslation('categories');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const { data: categories = [], isLoading, isError, refetch } = useGetCategoriesQuery();
  const [deleteCategory] = useDeleteCategoryMutation();
  const [type, setType] = useState<CategoryType>('expense');
  const [editing, setEditing] = useState<Category | 'new' | null>(null); // which dialog is open
  const [deleting, setDeleting] = useState<Category | null>(null);

  const shown = categories.filter((category) => category.type === type);
  const fallback = categories.find((category) => category.type === deleting?.type && category.isFallback);

  async function confirmDelete(category: Category) {
    setDeleting(null);
    try {
      await deleteCategory(category.id).unwrap();
      dispatch(showSnackbar({ message: t('deleted'), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    }
  }

  const aside = (
    <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'center' }}>
      <ToggleButtonGroup exclusive size="small" value={type} aria-label={t('typesLabel')} onChange={(_, value: CategoryType | null) => value && setType(value)}>
        {TYPES.map((value) => (
          <ToggleButton key={value} value={value}>
            {t(`types.${value}`)}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Button size="small" variant="outlined" startIcon={<Plus size={16} strokeWidth={1.75} aria-hidden />} aria-label={t(`dialog.addTitle.${type}`)} onClick={() => setEditing('new')}>
        {t('addShort')}
      </Button>
    </Box>
  );

  return (
    <Section id="categories" title={t('title')} description={t('intro')} aside={aside}>
      {isLoading && <CircularProgress aria-label={t('common:loading')} sx={{ display: 'block', mx: 'auto', my: 4 }} />}
      {isError && (
        <Alert severity="error" sx={{ mt: 2 }} action={<Button onClick={() => void refetch()}>{t('retry')}</Button>}>
          {t('loadError')}
        </Alert>
      )}
      {shown.length > 0 && (
        <Box component="ul" aria-label={t(`types.${type}`)} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {shown.map((category) => (
            <CategoryRow key={category.id} category={category} name={categoryName(category, language)} onEdit={() => setEditing(category)} />
          ))}
        </Box>
      )}

      {editing && (
        <CategoryDialog
          type={type}
          category={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onDelete={
            editing !== 'new' && !editing.isFallback
              ? () => {
                  setEditing(null);
                  setDeleting(editing);
                }
              : undefined
          }
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t('deleteConfirm.title')}
        message={t('deleteConfirm.message', {
          name: deleting ? categoryName(deleting, language) : '',
          fallback: fallback ? categoryName(fallback, language) : '',
        })}
        confirmLabel={t('deleteConfirm.confirm')}
        destructive
        onConfirm={() => deleting && void confirmDelete(deleting)}
        onCancel={() => setDeleting(null)}
      />
    </Section>
  );
}

// Colour dot + name, up to five keyword chips then "+N", and the pencil. Phone: the chips go under the name.
function CategoryRow({ category, name, onEdit }: { category: Category; name: string; onEdit: () => void }) {
  const { t } = useTranslation('categories');
  const nameId = useId();
  const more = category.keywords.length - SHOWN_KEYWORDS;
  const chipSx = { fontFamily: 'var(--font-mono)', fontSize: '0.78125rem', fontWeight: 500, color: 'text.secondary' } as const;
  return (
    <Box
      component="li"
      aria-labelledby={nameId}
      sx={{
        ...rowSx,
        py: 1.5,
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', sm: 'minmax(0, 170px) minmax(0, 1fr) auto' },
        gridTemplateAreas: { xs: '"name edit" "words words"', sm: '"name words edit"' },
        columnGap: 2,
        rowGap: 0.5,
        alignItems: 'center',
      }}
    >
      <Box sx={{ gridArea: 'name', display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', flex: 'none', bgcolor: category.color || DEFAULT_COLOR }} />
        <Typography id={nameId} sx={{ fontWeight: 500, fontSize: '0.9375rem', overflowWrap: 'anywhere' }}>
          {name}
        </Typography>
      </Box>
      <Box sx={{ gridArea: 'words', display: 'flex', flexWrap: 'wrap', gap: 0.75, minWidth: 0 }}>
        {category.isFallback && <Chip size="small" variant="outlined" label={t('fallback')} />}
        {category.keywords.slice(0, SHOWN_KEYWORDS).map((keyword) => (
          <Chip key={keyword} size="small" variant="outlined" label={keyword} sx={chipSx} />
        ))}
        {more > 0 && (
          <Chip
            size="small"
            variant="outlined"
            label={
              <>
                <span aria-hidden>+{more}</span>
                <Box component="span" sx={visuallyHidden}>
                  {t('moreKeywords', { count: more })}
                </Box>
              </>
            }
            sx={{ ...chipSx, color: 'ink3' }}
          />
        )}
      </Box>
      <IconButton aria-label={t('actions.edit', { name })} onClick={onEdit} sx={{ gridArea: 'edit', color: 'text.secondary' }}>
        <Pencil size={18} strokeWidth={1.75} aria-hidden />
      </IconButton>
    </Box>
  );
}

const visuallyHidden = { position: 'absolute', width: '1px', height: '1px', margin: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;
