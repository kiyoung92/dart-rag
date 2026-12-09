// 이후 마일스톤에서 제공될 화면의 자리표시자
import Link from 'next/link';
import { Notice } from './ui/Notice';

export function ComingSoon({ feature, milestone }: { feature: string; milestone: string }) {
  return (
    <div className="space-y-4">
      <Notice
        level="info"
        title={`이 기능(${feature})은 이후 마일스톤(${milestone})에서 제공됩니다.`}
      >
        <p>
          지금은{' '}
          <Link href="/settings" className="font-medium underline underline-offset-2">
            설정
          </Link>
          에서 우리 회사와 경쟁사를 지정할 수 있습니다.
        </p>
      </Notice>
    </div>
  );
}
