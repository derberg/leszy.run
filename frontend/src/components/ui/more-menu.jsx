import { useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { MoreVertical } from 'lucide-react'
import { cn } from '../../lib/utils.js'
import { Button } from './button.jsx'
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from './alert-dialog.jsx'

/**
 * The "⋯" menu of the phone and tablet layout: rare and destructive actions of one item.
 *
 * @param {Array<false|null|{ label: string, icon?: Function, onSelect: () => void, danger?: boolean,
 *   disabled?: boolean, confirm?: { title: string, text: import('react').ReactNode, action: string } }>} items
 *   falsy entries are skipped; `confirm` asks first
 */
export function MoreMenu({ items, label = 'Więcej', className }) {
  const [asking, setAsking] = useState(null)
  const shown = items.filter(Boolean)
  if (!shown.length) return null
  return (
    <>
      {/* Not modal: a dialog opened from an item would inherit the menu's page lock. */}
      <Menu.Root modal={false}>
        <Menu.Trigger asChild>
          <Button variant="ghost" size="icon" className={cn('text-apex-text', className)} aria-label={label}>
            <MoreVertical size={20} />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="end"
            sideOffset={2}
            collisionPadding={8}
            className="z-50 min-w-56 max-w-[calc(100vw-1rem)] border border-apex-border-bright bg-apex-surface-2 py-1 shadow-xl shadow-black/60"
          >
            {shown.map(it => {
              const Icon = it.icon
              return (
                <Menu.Item
                  key={it.label}
                  disabled={it.disabled}
                  onSelect={() => (it.confirm ? setAsking(it) : it.onSelect())}
                  className={cn(
                    'flex min-h-12 cursor-pointer items-center gap-3 px-4 text-base focus:bg-apex-surface-3 focus:outline-none data-[disabled]:opacity-40',
                    it.danger ? 'text-apex-red' : 'text-apex-text-bright',
                  )}
                >
                  {Icon && <Icon size={17} className="shrink-0" />}
                  {it.label}
                </Menu.Item>
              )
            })}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <AlertDialog open={!!asking} onOpenChange={o => { if (!o) setAsking(null) }}>
        <AlertDialogContent>
          <AlertDialogTitle>{asking?.confirm.title}</AlertDialogTitle>
          <AlertDialogDescription>{asking?.confirm.text}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel asChild><Button variant="outline">Anuluj</Button></AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button variant="destructive" onClick={() => asking.onSelect()}>{asking?.confirm.action}</Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
