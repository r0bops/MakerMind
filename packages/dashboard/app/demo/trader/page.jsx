import { redirect } from 'next/navigation';

export default function Page() {
  redirect('/desk?source=verified&view=pressure');
}
