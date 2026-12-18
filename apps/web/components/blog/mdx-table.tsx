import type { ComponentProps } from 'react';

export function MdxTable(props: ComponentProps<'table'>) {
  return (
    <div className="mdx-table custom-scrollbar overflow-x-auto overflow-y-hidden">
      <table {...props} />
    </div>
  );
}
