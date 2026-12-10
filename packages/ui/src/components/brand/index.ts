/**
 * @creatorweave/ui - Brand Components
 * Design system components based on application design specifications
 */

// ========== Buttons ==========
export {
  BrandButton,
  buttonVariants,
} from './buttons/button'
export type { BrandButtonProps } from './buttons/button'

// ========== Cards ==========
export {
  BrandCard,
  BrandCardHeader,
  BrandCardTitle,
  BrandCardDescription,
  BrandCardContent,
  BrandCardMetric,
  BrandCardFooter,
  cardVariants,
} from './cards/card'
export type { BrandCardProps } from './cards/card'

// ========== Badges ==========
export {
  BrandBadge,
  badgeVariants,
  tagVariants,
} from './badges/badge'

// ========== Inputs ==========
export {
  BrandInput,
  inputVariants,
} from './inputs/input'
export type { BrandInputProps } from './inputs/input'
export {
  BrandTextarea,
  textareaVariants,
} from './inputs/textarea'
export type { BrandTextareaProps } from './inputs/textarea'

// ========== Toasts ==========
export {
  BrandToast,
  toastVariants,
} from './toasts/toast'
export type { BrandToastProps } from './toasts/toast'

// ========== Toggles ==========
export {
  BrandSwitch,
} from './toggles/switch'

// ========== Checkboxes ==========
export {
  BrandCheckbox,
  checkboxVariants,
} from './checkboxes/checkbox'
export type { BrandCheckboxProps } from './checkboxes/checkbox'

// ========== Radios ==========
export {
  BrandRadio,
  BrandRadioGroup,
  radioVariants,
} from './radios/radio'
export type { BrandRadioProps } from './radios/radio'

// ========== Sliders ==========
export { BrandSlider } from './sliders/slider'
export type { BrandSliderProps, BrandSliderTick } from './sliders/slider'

// ========== Tabs ==========
export {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  tabsListVariants,
  tabsTriggerVariants,
} from './tabs/tabs'
export type { TabsListProps, TabsTriggerProps } from './tabs/tabs'

// ========== Progress ==========
export { BrandProgress } from './progress/progress'
export type { BrandProgressProps } from './progress/progress'

// ========== Skeleton ==========
export {
  BrandSkeleton,
  skeletonVariants,
} from './skeleton/skeleton'
export type { BrandSkeletonProps } from './skeleton/skeleton'

// ========== Dropdowns ==========
export {
  BrandSelect,
  BrandSelectGroup,
  BrandSelectValue,
  BrandSelectTrigger,
  BrandSelectContent,
  BrandSelectLabel,
  BrandSelectItem,
  BrandSelectSeparator,
} from './dropdowns/select'

// ========== Modals ==========
export {
  BrandDialog,
  BrandDialogPortal,
  BrandDialogOverlay,
  BrandDialogClose,
  BrandDialogTrigger,
  BrandDialogContent,
  BrandDialogHeader,
  BrandDialogBody,
  BrandDialogFooter,
  BrandDialogTitle,
  BrandDialogDescription,
} from './modals/dialog'

// ========== Accordions ==========
export {
  BrandAccordion,
  BrandAccordionItem,
  BrandAccordionTrigger,
  BrandAccordionContent,
} from './accordions/accordion'
export type { BrandAccordionTriggerProps } from './accordions/accordion'

// ========== Avatars ==========
export {
  BrandAvatar,
  BrandAvatarGroup,
  avatarSizes,
  fallbackColors,
} from './avatars/avatar'
export type { BrandAvatarProps, BrandAvatarGroupProps } from './avatars/avatar'
