// 21st.dev「Basic Item」(id 28573, bundui/item1) 받은 코드.
// 바꾼 것: 꾸러미의 의존 부품 item.tsx(shadcn Item)를 쓴다. [a]:hover:bg-accent/50 → [a]:hover:bg-hover/50(accent 별칭 없음). muted variant bg-muted/50은 그대로(muted=cream). size say(마스코트 말풍선 카드: sm 여백에 글 text-base 굵게 가운데)를 더함. 설정 1~3단계 큰 글(사용자 2026-11-09 「1,2,3 글씨 더 키워도될거같고」): size setup(sm 여백, 글·제목·설명 text-base)을 더했다. 대시보드 메시지 상자 문장 줄 큰 글(사용자 2026-11-18 「메시지박스 글씨 키워」): size talk(sm 여백, 글·제목·설명 text-base)을 더했다.
// PPT 토큰 v4(2026-12-03): monitor·states·verdict는 모서리 0, 그림자 없음, 바탕 paper·panel, 강조선 brand. 오른쪽 열 글 크기는 monitor-mascot.css가 토큰 변수로 준다.
// 원래 글 크기: text-sm(14px). 받은 크기 그대로다(item·제목·설명 text-sm). 더 큰 글은 npm run lint(scripts/lint-ui-type.ts)가 막는다.
// 커진 글은 say·setup·talk 줄과 현재 판단 제목(decision, 사용자 2026-11-29)에만 쓴다(scripts/lint-ui-type.ts USER_SIZES).

import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"
import { Separator } from "@/components/ui/separator"

function ItemGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      role="list"
      data-slot="item-group"
      className={cn("group/item-group flex flex-col", className)}
      {...props}
    />
  )
}

function ItemSeparator({
  className,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="item-separator"
      orientation="horizontal"
      className={cn("my-0", className)}
      {...props}
    />
  )
}

const itemVariants = cva(
  "group/item flex items-center border border-transparent text-sm rounded-md transition-colors [a]:hover:bg-hover/50 [a]:transition-colors duration-100 flex-wrap outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline: "border-border",
        monitor: "rounded-none border-0 border-t border-t-brand bg-paper [&_h2]:font-bold [&_small]:text-ink-3",
        states: "rounded-none border-0 bg-transparent [&>*]:bg-panel [&_small]:text-ink-3 [&_strong]:text-lg [&_strong]:font-bold",
        verdict: "rounded-none border-0 bg-panel [&_h2]:font-bold [&_[data-decision-action]]:text-brand",
        signal: "rounded-md bg-inset/65 [&_p]:break-words [&_small]:font-mono [&_small]:text-ink-3",
        muted: "bg-muted/50",
      },
      size: {
        default: "p-4 gap-4 ",
        sm: "py-3 px-4 gap-2.5",
        say: "py-3 px-4 gap-2.5 text-base font-bold text-center",
        setup: "py-3 px-4 gap-2.5 text-base **:data-[slot=item-title]:text-base **:data-[slot=item-description]:text-base",
        talk: "py-3 px-4 gap-2.5 text-base **:data-[slot=item-title]:text-base **:data-[slot=item-description]:text-base",
        decision: "py-3 px-4 gap-2.5 **:data-[slot=item-title]:text-lg **:data-[slot=item-title]:font-bold",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Item({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof itemVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "div"
  return (
    <Comp
      data-slot="item"
      data-variant={variant}
      data-size={size}
      className={cn(itemVariants({ variant, size, className }))}
      {...props}
    />
  )
}

const itemMediaVariants = cva(
  "flex shrink-0 items-center justify-center gap-2 group-has-[[data-slot=item-description]]/item:self-start [&_svg]:pointer-events-none group-has-[[data-slot=item-description]]/item:translate-y-0.5",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "size-8 border rounded-sm bg-muted [&_svg:not([class*='size-'])]:size-4",
        image:
          "size-10 rounded-sm overflow-hidden [&_img]:size-full [&_img]:object-cover",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function ItemMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof itemMediaVariants>) {
  return (
    <div
      data-slot="item-media"
      data-variant={variant}
      className={cn(itemMediaVariants({ variant, className }))}
      {...props}
    />
  )
}

function ItemContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn(
        "flex flex-1 flex-col gap-1 [&+[data-slot=item-content]]:flex-none",
        className
      )}
      {...props}
    />
  )
}

function ItemTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-title"
      className={cn(
        "flex w-fit items-center gap-2 text-sm leading-snug font-medium",
        className
      )}
      {...props}
    />
  )
}

function ItemDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="item-description"
      className={cn(
        "text-muted-foreground line-clamp-2 text-sm leading-normal font-normal text-balance",
        "[&>a:hover]:text-primary [&>a]:underline [&>a]:underline-offset-4",
        className
      )}
      {...props}
    />
  )
}

function ItemActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-actions"
      className={cn("flex items-center gap-2", className)}
      {...props}
    />
  )
}

function ItemHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-header"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className
      )}
      {...props}
    />
  )
}

function ItemFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-footer"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className
      )}
      {...props}
    />
  )
}

export {
  Item,
  ItemMedia,
  ItemContent,
  ItemActions,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
  ItemDescription,
  ItemHeader,
  ItemFooter,
}
