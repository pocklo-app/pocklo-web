import { Component, ElementRef, EventEmitter, HostListener, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild } from '@angular/core';

export interface MediaSource {
  url: string;
  expiresAt?: number;
}

@Component({
  selector: 'app-media-player',
  templateUrl: './media-player.component.html',
  styleUrls: ['./media-player.component.less'],
})
export class MediaPlayerComponent implements OnChanges, OnDestroy {
  @Input() kind: 'audio' | 'video' = 'audio';
  @Input() src = '';
  @Input() name = '';
  @Input() poster = '';
  @Input() cors = false;
  @Input() expiresAt = 0;
  @Input() refreshSource?: () => Promise<MediaSource>;
  @Output() positionChange = new EventEmitter<number>();
  @ViewChild('media') private media?: ElementRef<HTMLMediaElement>;
  @ViewChild('player') private player?: ElementRef<HTMLElement>;
  @ViewChild('frame') private frame?: ElementRef<HTMLDialogElement>;

  url = '';
  time = 0;
  duration = 0;
  buffered = 0;
  draftTime: number | null = null;
  volume = 1;
  muted = false;
  playing = false;
  waiting = false;
  refreshing = false;
  expanded = false;
  nativeFullscreen = false;
  showRates = false;
  rate = 1;
  error = '';
  readonly rates = [.5, .75, 1, 1.25, 1.5, 2];
  private deadline = 0;
  private autoRetried = false;
  private sourceRevision = 0;
  private restore?: { time: number; play: boolean };

  ngOnChanges(changes: SimpleChanges) {
    if (!changes['src']) return;
    this.sourceRevision++;
    this.url = this.src;
    this.deadline = this.expiresAt;
    this.restore = undefined;
    this.time = this.duration = this.buffered = 0;
    this.draftTime = null;
    this.playing = this.waiting = this.refreshing = this.autoRetried = false;
    this.error = '';
  }

  ngOnDestroy() {
    this.sourceRevision++;
    this.media?.nativeElement.pause();
  }

  get shownTime() { return this.draftTime ?? this.time; }
  get playedPercent() { return this.duration ? Math.min(100, this.shownTime / this.duration * 100) : 0; }
  get bufferedPercent() { return this.duration ? Math.max(this.playedPercent, Math.min(100, this.buffered / this.duration * 100)) : 0; }
  get isFullscreen() { return this.expanded || this.nativeFullscreen; }
  get expired() { return !!this.deadline && Date.now() >= this.deadline - 15_000; }

  label(time: number): string {
    const seconds = Math.floor(time || 0);
    const minutes = Math.floor(seconds / 60);
    const remainder = String(seconds % 60).padStart(2, '0');
    return minutes < 60 ? minutes + ':' + remainder
      : Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + remainder;
  }

  onMetadata() {
    const media = this.media?.nativeElement;
    if (!media) return;
    this.readDuration();
    media.playbackRate = this.rate;
    this.readVolume();
    this.waiting = false;
    this.error = '';
    const restore = this.restore;
    this.restore = undefined;
    if (restore) {
      if (this.duration) media.currentTime = Math.min(restore.time, this.duration);
      if (restore.play) void this.play();
    }
    this.readTime();
  }

  readDuration() {
    const duration = this.media?.nativeElement.duration;
    this.duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    this.readBuffered();
  }

  readTime() {
    const time = this.media?.nativeElement.currentTime;
    if (!Number.isFinite(time)) return;
    this.time = time;
    this.positionChange.emit(time);
  }

  readBuffered() {
    const ranges = this.media?.nativeElement.buffered;
    this.buffered = ranges?.length ? ranges.end(ranges.length - 1) : 0;
  }

  readVolume() {
    const media = this.media?.nativeElement;
    if (!media) return;
    this.muted = media.muted;
    this.volume = media.volume;
  }

  syncPlaying() {
    const media = this.media?.nativeElement;
    this.playing = !!media && !media.paused && !media.ended;
    if (media?.paused || media?.ended) this.waiting = false;
  }

  async togglePlayback() {
    const media = this.media?.nativeElement;
    if (!media || this.refreshing) return;
    if (!media.paused) media.pause();
    else if (this.expired && this.refreshSource) await this.renew(this.time, true);
    else await this.play();
  }

  private async play() {
    const media = this.media?.nativeElement;
    const revision = this.sourceRevision;
    try {
      await media?.play();
    } catch (error) {
      if (revision === this.sourceRevision && error?.name !== 'AbortError' && !this.refreshing && !this.error) {
        this.error = '无法开始播放，请重试。';
      }
    }
  }

  seek(value: number) {
    const media = this.media?.nativeElement;
    this.draftTime = null;
    if (!media || !this.duration || !Number.isFinite(value) || this.refreshing) return;
    const position = Math.min(this.duration, Math.max(0, value));
    if (this.expired && this.refreshSource) void this.renew(position, !media.paused);
    else media.currentTime = position;
  }

  toggleMute() {
    const media = this.media?.nativeElement;
    if (!media) return;
    if (!media.muted && media.volume === 0) media.volume = 1;
    else media.muted = !media.muted;
    this.readVolume();
  }

  setVolume(value: number) {
    const media = this.media?.nativeElement;
    if (!media || !Number.isFinite(value)) return;
    media.volume = Math.max(0, Math.min(1, value));
    media.muted = value === 0;
    this.readVolume();
  }

  setRate(rate: number) {
    const media = this.media?.nativeElement;
    if (!media) return;
    media.playbackRate = rate;
    this.rate = media.playbackRate;
    this.showRates = false;
    this.player?.nativeElement.querySelector<HTMLButtonElement>('.rate-trigger')?.focus();
  }

  onError() {
    if (this.refreshing) return;
    this.waiting = false;
    const media = this.media?.nativeElement;
    if (this.refreshSource && !this.autoRetried && (this.expired || !!this.deadline)) {
      this.autoRetried = true;
      void this.renew(this.time, this.playing);
      return;
    }
    this.playing = false;
    this.error = media?.error?.code === 4 ? '此文件暂时无法预览，可下载原文件。' : '媒体加载失败，请重试。';
  }

  retry() {
    if (this.refreshing) return;
    this.autoRetried = false;
    void this.renew(this.time, false);
  }

  private async renew(time: number, play: boolean) {
    const media = this.media?.nativeElement;
    if (this.refreshing || !media) return;
    const revision = this.sourceRevision;
    media.pause();
    this.refreshing = true;
    this.error = '';
    try {
      const next = this.refreshSource ? await this.refreshSource() : { url: this.url };
      if (revision !== this.sourceRevision) return;
      if (!next.url) throw new Error();
      this.restore = { time, play };
      this.deadline = next.expiresAt || 0;
      this.buffered = 0;
      if (this.url === next.url) media.load();
      else this.url = next.url;
    } catch (error) {
      if (revision === this.sourceRevision) {
        this.error = error?.status === 404 ? '此媒体已不可用。' : '无法重新读取媒体，请稍后重试。';
      }
    } finally {
      if (revision === this.sourceRevision) this.refreshing = false;
    }
  }

  async toggleFullscreen() {
    const player = this.player?.nativeElement;
    if (!player || this.kind !== 'video') return;
    if (document.fullscreenElement === player) {
      await document.exitFullscreen();
    } else if (this.expanded) {
      this.closeExpanded();
    } else {
      // Request fullscreen on the player surface so that the custom controls stay visible.
      try {
        if (!player.requestFullscreen) throw new Error();
        await player.requestFullscreen();
      } catch {
        const frame = this.frame?.nativeElement;
        if (!frame?.isConnected) return;
        frame.close();
        frame.showModal();
        this.expanded = true;
      }
    }
  }

  closeExpanded(event?: Event) {
    event?.preventDefault();
    event?.stopPropagation();
    if (!this.expanded) return;
    this.expanded = false;
    const frame = this.frame.nativeElement;
    frame.close();
    frame.show();
    frame.querySelector<HTMLButtonElement>('.fullscreen-trigger')?.focus({ preventScroll: true });
  }

  @HostListener('document:fullscreenchange')
  fullscreenChanged() {
    this.nativeFullscreen = document.fullscreenElement === this.player?.nativeElement;
  }

  @HostListener('document:pointerdown', ['$event'])
  closeRateMenu(event: PointerEvent) {
    const target = event.target as HTMLElement;
    if (this.showRates && (!this.player?.nativeElement.contains(target) || !target.closest('.rate-control, .rates'))) {
      this.showRates = false;
    }
  }

  keyboard(event: KeyboardEvent) {
    if (event.key === 'Escape' && (this.showRates || this.expanded)) {
      event.preventDefault();
      event.stopPropagation();
      if (this.showRates) this.setRate(this.rate);
      else this.closeExpanded();
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey || ![' ', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.stopPropagation();
    const target = event.target as HTMLElement;
    if (target.closest('input') || this.showRates) return;
    if (event.key === ' ' && target.closest('button')) return;
    event.preventDefault();
    if (event.key === ' ') void this.togglePlayback();
    else this.seek(this.time + (event.key === 'ArrowLeft' ? -5 : 5));
  }
}
