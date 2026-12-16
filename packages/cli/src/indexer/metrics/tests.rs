use super::*;
use pretty_assertions::assert_eq;

fn chain(chain_id: i64, progress_block_number: i64) -> ChainMetrics {
    ChainMetrics {
        chain_id,
        powered_by_hyper_sync: true,
        num_events_processed: 7.,
        start_block: 100,
        source_block_number: 1000,
        progress_block_number,
        buffer_block_number: progress_block_number,
        partitions_count: 1,
        ..ChainMetrics::default()
    }
}

fn sample_lines(rendered: &str, prefix: &str) -> Vec<String> {
    rendered
        .lines()
        .filter(|line| line.starts_with(prefix))
        .map(str::to_string)
        .collect()
}

#[test]
fn keeps_at_most_three_decimals_as_javascript_spells_numbers() {
    assert_eq!(
        [
            816.8360346669994,
            3.,
            0.0005,
            0.0015,
            -0.0001,
            1700000123.456,
            12.3456,
            1e21,
            f64::NAN,
        ]
        .map(format_value),
        [
            "816.836",
            "3",
            "0.001",
            "0.002",
            "0",
            "1700000123.456",
            "12.346",
            "1e+21",
            "NaN"
        ]
        .map(String::from)
    );
}

#[test]
fn escapes_quotes_backslashes_and_newlines_and_passes_commas_and_equals_through() {
    assert_eq!(
        escape_label_value("weird \"name\",a=b \\ with\nnewline"),
        "weird \\\"name\\\",a=b \\\\ with\\nnewline"
    );
}

#[test]
fn renders_only_the_indexer_info_without_a_snapshot() {
    assert_eq!(
        render(None),
        format!(
            "# HELP envio_info Information about the indexer\n\
             # TYPE envio_info gauge\n\
             envio_info{{version=\"{VERSION}\"}} 1\n"
        )
    );
}

#[test]
fn escapes_both_the_effect_and_the_scope_label_values() {
    let snapshot = Snapshot {
        host: HostCounters {
            effects: vec![EffectMetrics {
                effect: "a\",b=c".to_string(),
                scope: "d\"e".to_string(),
                call_count: 2.,
                ..EffectMetrics::default()
            }],
            ..HostCounters::default()
        },
        ..Snapshot::default()
    };
    assert_eq!(
        sample_lines(&render(Some(&snapshot)), "envio_effect_call_total"),
        vec!["envio_effect_call_total{effect=\"a\\\",b=c\",scope=\"d\\\"e\"} 2"]
    );
}

// https://github.com/enviodev/hyperindex/issues/1979
#[test]
fn renders_a_delivery_effects_empty_queue_as_zero_and_a_reads_not_at_all() {
    let snapshot = with_effects(vec![
        EffectMetrics {
            effect: "notifySwap".to_string(),
            scope: "1".to_string(),
            is_delivery: true,
            ..EffectMetrics::default()
        },
        EffectMetrics {
            effect: "getMetadata".to_string(),
            scope: "1".to_string(),
            ..EffectMetrics::default()
        },
    ]);
    assert_eq!(
        sample_lines(&render(Some(&snapshot)), "envio_effect_queue{"),
        vec!["envio_effect_queue{effect=\"notifySwap\",scope=\"1\"} 0"]
    );
}

#[test]
fn omits_the_height_stream_families_when_no_source_subscribes() {
    assert_eq!(
        sample_lines(
            &render(Some(&Snapshot::default())),
            "# HELP envio_source_height_stream"
        ),
        Vec::<String>::new()
    );
}

#[test]
fn renders_a_stream_that_never_connected_as_zero_connects() {
    let snapshot = Snapshot {
        source_height_streams: vec![SourceHeightStreamMetrics {
            source: "RPC (rpc.example.com)".to_string(),
            chain_id: 1,
            connect_count: 0,
            disconnects_by_reason: vec![],
        }],
        ..Snapshot::default()
    };
    assert_eq!(
        sample_lines(&render(Some(&snapshot)), "envio_source_height_stream"),
        vec![
            "envio_source_height_stream_connects_total{source=\"RPC (rpc.example.com)\",chainId=\"1\"} 0"
        ]
    );
}

#[test]
fn sums_height_stream_samples_that_share_a_source_name_and_chain() {
    let stream = |connect_count, disconnects: &[(&str, u32)]| SourceHeightStreamMetrics {
        source: "RPC (rpc.example.com)".to_string(),
        chain_id: 1,
        connect_count,
        disconnects_by_reason: disconnects
            .iter()
            .map(|(reason, count)| (reason.to_string(), *count))
            .collect(),
    };
    let snapshot = Snapshot {
        // Two RPC urls on one host share a source name, and duplicate samples
        // would make Prometheus reject the whole scrape.
        source_height_streams: vec![
            stream(2, &[("rotated", 3)]),
            stream(1, &[("rotated", 4), ("stale", 5)]),
        ],
        ..Snapshot::default()
    };
    assert_eq!(
        sample_lines(&render(Some(&snapshot)), "envio_source_height_stream"),
        vec![
            "envio_source_height_stream_connects_total{source=\"RPC (rpc.example.com)\",chainId=\"1\"} 3",
            "envio_source_height_stream_disconnects_total{source=\"RPC (rpc.example.com)\",chainId=\"1\",reason=\"rotated\"} 7",
            "envio_source_height_stream_disconnects_total{source=\"RPC (rpc.example.com)\",chainId=\"1\",reason=\"stale\"} 5",
        ]
    );
}

#[test]
fn sums_source_requests_that_share_a_source_name_and_chain() {
    let request =
        |chain_id, method: &str, response_blocks, empty_response_count| SourceRequestMetrics {
            source: "HyperSync".to_string(),
            chain_id,
            method: method.to_string(),
            count: 1,
            seconds: 0.,
            response_blocks,
            empty_response_count,
        };
    let snapshot = Snapshot {
        source_requests: vec![
            request(1, "getLogs", Some(30), 1),
            request(1, "getLogs", Some(12), 2),
            // A chain whose every response carried blocks still renders the
            // empty counter, flat at zero.
            request(2, "getLogs", Some(7), 0),
            // A stream push isn't measured in blocks, so it stays out of both.
            request(1, "heightPush", None, 0),
        ],
        ..Snapshot::default()
    };
    assert_eq!(
        sample_lines(&render(Some(&snapshot)), "envio_source_response"),
        vec![
            "envio_source_response_blocks_total{source=\"HyperSync\",chainId=\"1\",method=\"getLogs\"} 42",
            "envio_source_response_blocks_total{source=\"HyperSync\",chainId=\"2\",method=\"getLogs\"} 7",
            "envio_source_response_empty_total{source=\"HyperSync\",chainId=\"1\",method=\"getLogs\"} 3",
            "envio_source_response_empty_total{source=\"HyperSync\",chainId=\"2\",method=\"getLogs\"} 0",
        ]
    );
}

/// The text the ReScript renderer produced for the same snapshot, copied from
/// its test: dashboards and the e2e tests read these exact bytes.
#[test]
fn renders_every_metric_family_from_a_fully_populated_snapshot() {
    let snapshot = Snapshot {
        start_time: 1700000000000.,
        metric_time: 1700000123456.,
        elapsed_seconds: 123.456,
        target_buffer_size: 5000.,
        is_in_reorg_threshold: true,
        has_arrived_at_head: true,
        rollback_enabled: true,
        max_batch_size: 5000,
        processing_stalled_on_fetch_seconds: 6.02,
        rollback_seconds: 0.25,
        rollback_count: 2,
        rollback_events_count: 42.,
        chains: vec![ChainMetrics {
            chain_id: 1,
            powered_by_hyper_sync: true,
            first_event_block_number: Some(100),
            ready_at: Some(0.),
            num_events_processed: 12345.,
            start_block: 0,
            end_block: Some(1000),
            source_block_number: 305,
            progress_block_number: 200,
            progress_block_time: Some(1700000000),
            progress_latency_ms: Some(1500),
            buffer_block_number: 260,
            num_addresses: 7,
            addresses_by_contract: vec![("Gravatar".to_string(), 5), ("NftFactory".to_string(), 2)],
            concurrency: 2,
            partitions_count: 3,
            buffer_size: 42,
            buffer_bytes: 0.,
            address_store_bytes: 0.,
            idle_seconds: 1.5,
            waiting_for_new_block_seconds: 2.5,
            querying_seconds: 3.5,
            block_range_fetch_seconds: 10.123456,
            parse_seconds: 4.2,
            block_range_fetch_count: 5.,
            block_range_fetched_events: 500.,
            block_range_fetched_blocks: 250.,
            reorg_count: 2,
            reorg_detected_block: Some(199),
            rollback_target_block: Some(180),
            rate_limit_time_ms: 1500.,
            rate_limit_reset_in_ms: None,
        }],
        source_requests: vec![
            SourceRequestMetrics {
                source: "HyperSync".to_string(),
                chain_id: 1,
                method: "getLogs".to_string(),
                count: 42,
                seconds: 33.75,
                response_blocks: Some(1234),
                empty_response_count: 9,
            },
            SourceRequestMetrics {
                source: "HyperSync".to_string(),
                chain_id: 1,
                method: "heightPush".to_string(),
                count: 7,
                seconds: 0.,
                response_blocks: None,
                empty_response_count: 0,
            },
            SourceRequestMetrics {
                source: "HyperSync".to_string(),
                chain_id: 1,
                method: "heightPushIgnored".to_string(),
                count: 0,
                seconds: 0.,
                response_blocks: None,
                empty_response_count: 0,
            },
        ],
        source_heights: vec![SourceHeightMetrics {
            source: "HyperSync".to_string(),
            chain_id: 1,
            height: 305,
        }],
        source_height_streams: vec![SourceHeightStreamMetrics {
            source: "HyperSync".to_string(),
            chain_id: 1,
            connect_count: 3,
            disconnects_by_reason: vec![("rotated".to_string(), 4), ("401".to_string(), 1)],
        }],
        host: HostCounters {
            preload_seconds: 12.3456,
            processing_seconds: 7.891,
            processing_stalled_on_storage_write_seconds: 1.33,
            handlers: vec![HandlerMetrics {
                contract: "ERC20".to_string(),
                event: "Transfer".to_string(),
                processing_seconds: 3.1419,
                processing_count: 1000.,
                preload_seconds: 2.5,
                preload_count: 1000.,
                preload_seconds_total: 6.5,
            }],
            effects: vec![EffectMetrics {
                effect: "getMetadata".to_string(),
                scope: "crossChain".to_string(),
                call_seconds: 8.4,
                call_seconds_total: 20.9,
                call_count: 300.,
                active_calls_count: 1.,
                queue_count: 4.,
                queue_wait_seconds: 1.75,
                is_delivery: false,
                invalidations_count: 3.,
                cache_count: Some(128.),
                cache_count_at_start: 0.,
                retry_count: 4.,
                timeout_count: 1.,
            }],
            storage_loads: vec![StorageLoadMetrics {
                operation: "getTransfers".to_string(),
                storage: "postgres".to_string(),
                seconds: 5.5,
                seconds_total: 9.9,
                count: 250.,
                where_size: 400.,
                size: 1200.,
            }],
            storage_writes: vec![StorageWriteMetrics {
                storage: "postgres".to_string(),
                seconds: 15.25,
                count: 80.,
            }],
            history_prunes: vec![HistoryPruneMetrics {
                entity: "Account".to_string(),
                seconds: 0.5,
                count: 3.,
            }],
        },
    };
    assert_eq!(
        render(Some(&snapshot)),
        include_str!("every_family.prom").replace("{VERSION}", VERSION)
    );
}

fn run_reading() -> RunReading {
    RunReading {
        start_time: 1000.,
        metric_time: 5000.,
        elapsed_seconds: 9.,
        target_buffer_size: 100.,
    }
}

fn handler(event: &str, processing_count: f64) -> HandlerMetrics {
    HandlerMetrics {
        contract: "Token".to_string(),
        event: event.to_string(),
        processing_seconds: 1.,
        processing_count,
        preload_seconds: 0.5,
        preload_count: 2.,
        preload_seconds_total: 3.,
    }
}

fn effect(cache_count: Option<f64>, cache_count_at_start: f64) -> EffectMetrics {
    EffectMetrics {
        effect: "getMetadata".to_string(),
        scope: "crossChain".to_string(),
        call_seconds: 1.,
        call_seconds_total: 2.,
        call_count: 3.,
        active_calls_count: 1.,
        queue_count: 2.,
        queue_wait_seconds: 0.25,
        is_delivery: false,
        invalidations_count: 1.,
        cache_count,
        cache_count_at_start,
        retry_count: 3.,
        timeout_count: 1.,
    }
}

fn with_effects(effects: Vec<EffectMetrics>) -> Snapshot {
    Snapshot {
        host: HostCounters {
            effects,
            ..HostCounters::default()
        },
        ..Snapshot::default()
    }
}

// https://github.com/enviodev/hyperindex/issues/1862
#[test]
fn counts_the_rows_workers_of_a_cross_chain_cache_started_from_once() {
    let merged = merge(
        &[
            with_effects(vec![effect(Some(7.), 5.)]),
            with_effects(vec![effect(Some(6.), 5.)]),
        ],
        &run_reading(),
    );
    // 5 stored rows, then 2 and 1 written by each.
    assert_eq!(merged.host.effects[0].cache_count, Some(8.));
}

#[test]
fn returns_one_workers_snapshot_unchanged_taking_the_clock_from_the_run() {
    let only = Snapshot {
        start_time: 777.,
        metric_time: 888.,
        elapsed_seconds: 42.,
        max_batch_size: 5000,
        chains: vec![chain(1, 400)],
        host: HostCounters {
            processing_seconds: 1.5,
            handlers: vec![handler("Transfer", 4.)],
            effects: vec![effect(Some(7.), 0.)],
            ..HostCounters::default()
        },
        ..Snapshot::default()
    };
    assert_eq!(
        merge(std::slice::from_ref(&only), &run_reading()),
        Snapshot {
            start_time: 1000.,
            metric_time: 5000.,
            elapsed_seconds: 9.,
            target_buffer_size: 100.,
            ..only
        }
    );
}

#[test]
fn concatenates_chain_series_sums_what_shares_a_key_and_folds_the_scalars() {
    let first = Snapshot {
        target_buffer_size: 100.,
        max_batch_size: 5000,
        is_in_reorg_threshold: false,
        rollback_enabled: true,
        rollback_count: 1,
        chains: vec![chain(1, 400)],
        host: HostCounters {
            processing_seconds: 1.5,
            handlers: vec![handler("Transfer", 4.)],
            effects: vec![effect(Some(7.), 0.)],
            storage_writes: vec![StorageWriteMetrics {
                storage: "Postgres".to_string(),
                seconds: 2.,
                count: 3.,
            }],
            ..HostCounters::default()
        },
        ..Snapshot::default()
    };
    let second = Snapshot {
        target_buffer_size: 50.,
        max_batch_size: 1000,
        is_in_reorg_threshold: true,
        has_arrived_at_head: true,
        rollback_enabled: true,
        rollback_count: 2,
        chains: vec![chain(137, 400)],
        host: HostCounters {
            processing_seconds: 0.5,
            handlers: vec![handler("Transfer", 6.), handler("Approval", 1.)],
            effects: vec![effect(None, 0.)],
            storage_writes: vec![StorageWriteMetrics {
                storage: "Postgres".to_string(),
                seconds: 1.,
                count: 4.,
            }],
            ..HostCounters::default()
        },
        ..Snapshot::default()
    };
    assert_eq!(
        merge(&[first, second], &run_reading()),
        Snapshot {
            start_time: 1000.,
            metric_time: 5000.,
            elapsed_seconds: 9.,
            // Every worker holds a pool of the run's target, so the targets
            // are one number the run was configured with, not a total.
            target_buffer_size: 100.,
            max_batch_size: 5000,
            // One worker still below the threshold speaks for the whole run,
            // exactly as for arriving at the head.
            is_in_reorg_threshold: false,
            has_arrived_at_head: false,
            rollback_enabled: true,
            rollback_count: 3,
            chains: vec![chain(1, 400), chain(137, 400)],
            host: HostCounters {
                processing_seconds: 2.,
                handlers: vec![
                    HandlerMetrics {
                        processing_seconds: 2.,
                        preload_seconds: 1.,
                        preload_count: 4.,
                        preload_seconds_total: 6.,
                        ..handler("Transfer", 10.)
                    },
                    handler("Approval", 1.),
                ],
                effects: vec![EffectMetrics {
                    call_seconds: 2.,
                    call_seconds_total: 4.,
                    call_count: 6.,
                    active_calls_count: 2.,
                    queue_count: 4.,
                    queue_wait_seconds: 0.5,
                    invalidations_count: 2.,
                    retry_count: 6.,
                    timeout_count: 2.,
                    ..effect(Some(7.), 0.)
                }],
                storage_writes: vec![StorageWriteMetrics {
                    storage: "Postgres".to_string(),
                    seconds: 3.,
                    count: 7.,
                }],
                ..HostCounters::default()
            },
            ..Snapshot::default()
        }
    );
}

#[test]
fn merges_no_worker_into_an_indexer_that_has_reported_nothing_yet() {
    assert_eq!(
        merge(&[], &run_reading()),
        Snapshot {
            start_time: 1000.,
            metric_time: 5000.,
            elapsed_seconds: 9.,
            target_buffer_size: 100.,
            ..Snapshot::default()
        }
    );
}

#[test]
fn a_snapshot_crosses_to_the_supervisor_as_it_was_taken() {
    let report = WorkerReport {
        snapshot: Snapshot {
            chains: vec![chain(1, 400)],
            host: HostCounters {
                effects: vec![effect(None, 0.)],
                ..HostCounters::default()
            },
            ..Snapshot::default()
        },
        runtime: runtime_sample(50., vec![]),
    };
    let sent = serde_json::to_string(&report).unwrap();
    assert_eq!(serde_json::from_str::<WorkerReport>(&sent).unwrap(), report);
}

fn runtime_sample(heap_used_bytes: f64, gc: Vec<GcPauses>) -> RuntimeSample {
    RuntimeSample {
        cpu_user_seconds: 1.5,
        cpu_system_seconds: 0.5,
        process_start_time_seconds: 1700000000.,
        resident_memory_bytes: 300.,
        heap_total_bytes: 200.,
        heap_used_bytes,
        external_memory_bytes: 10.,
        event_loop_utilization: 0.25,
        event_loop_lag_mean_seconds: 0.001,
        event_loop_lag_min_seconds: 0.,
        event_loop_lag_max_seconds: 0.002,
        event_loop_lag_stddev_seconds: 0.0005,
        event_loop_lag_p50_seconds: 0.001,
        event_loop_lag_p90_seconds: 0.0015,
        event_loop_lag_p99_seconds: 0.002,
        heap_spaces: vec![HeapSpace {
            space: "new".to_string(),
            size: 100.,
            used: 40.,
            available: 60.,
        }],
        active_resources: vec![ActiveResources {
            resource_type: "TCPSocketWrap".to_string(),
            count: 2.,
        }],
        gc,
        node_version: "v24.1.2".to_string(),
    }
}

/// Comment lines are the same in every layout, so only samples are compared.
fn runtime_samples(rendered: &str) -> Vec<String> {
    rendered
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_string)
        .collect()
}

#[test]
fn renders_one_process_without_labels_and_a_runs_processes_under_a_worker_label() {
    let one = runtime_sample(150., vec![]);
    let worker_1 = runtime_sample(50., vec![]);
    let worker_137 = runtime_sample(
        150.,
        vec![GcPauses {
            kind: "minor".to_string(),
            count: 3.,
            seconds: 0.03,
        }],
    );
    assert_eq!(
        (
            runtime_samples(&render_runtime(&[(None, &one)])),
            runtime_samples(&render_runtime(&[
                (Some("1"), &worker_1),
                (Some("137"), &worker_137),
            ])),
        ),
        (
            [
                "process_cpu_user_seconds_total 1.5",
                "process_cpu_system_seconds_total 0.5",
                "process_cpu_seconds_total 2",
                "process_start_time_seconds 1700000000",
                "process_resident_memory_bytes 300",
                "nodejs_heap_size_total_bytes 200",
                "nodejs_heap_size_used_bytes 150",
                "nodejs_external_memory_bytes 10",
                "nodejs_eventloop_utilization 0.25",
                "nodejs_eventloop_lag_mean_seconds 0.001",
                "nodejs_eventloop_lag_min_seconds 0",
                "nodejs_eventloop_lag_max_seconds 0.002",
                "nodejs_eventloop_lag_stddev_seconds 0.001",
                "nodejs_eventloop_lag_p50_seconds 0.001",
                "nodejs_eventloop_lag_p90_seconds 0.002",
                "nodejs_eventloop_lag_p99_seconds 0.002",
                "nodejs_heap_space_size_total_bytes{space=\"new\"} 100",
                "nodejs_heap_space_size_used_bytes{space=\"new\"} 40",
                "nodejs_heap_space_size_available_bytes{space=\"new\"} 60",
                "nodejs_active_resources{type=\"TCPSocketWrap\"} 2",
                "nodejs_active_resources_total 2",
                "nodejs_version_info{version=\"v24.1.2\",major=\"24\",minor=\"1\",patch=\"2\"} 1",
            ]
            .map(String::from)
            .to_vec(),
            [
                "process_cpu_user_seconds_total{worker=\"1\"} 1.5",
                "process_cpu_user_seconds_total{worker=\"137\"} 1.5",
                "process_cpu_system_seconds_total{worker=\"1\"} 0.5",
                "process_cpu_system_seconds_total{worker=\"137\"} 0.5",
                "process_cpu_seconds_total{worker=\"1\"} 2",
                "process_cpu_seconds_total{worker=\"137\"} 2",
                "process_start_time_seconds{worker=\"1\"} 1700000000",
                "process_start_time_seconds{worker=\"137\"} 1700000000",
                "process_resident_memory_bytes{worker=\"1\"} 300",
                "process_resident_memory_bytes{worker=\"137\"} 300",
                "nodejs_heap_size_total_bytes{worker=\"1\"} 200",
                "nodejs_heap_size_total_bytes{worker=\"137\"} 200",
                "nodejs_heap_size_used_bytes{worker=\"1\"} 50",
                "nodejs_heap_size_used_bytes{worker=\"137\"} 150",
                "nodejs_external_memory_bytes{worker=\"1\"} 10",
                "nodejs_external_memory_bytes{worker=\"137\"} 10",
                "nodejs_eventloop_utilization{worker=\"1\"} 0.25",
                "nodejs_eventloop_utilization{worker=\"137\"} 0.25",
                "nodejs_eventloop_lag_mean_seconds{worker=\"1\"} 0.001",
                "nodejs_eventloop_lag_mean_seconds{worker=\"137\"} 0.001",
                "nodejs_eventloop_lag_min_seconds{worker=\"1\"} 0",
                "nodejs_eventloop_lag_min_seconds{worker=\"137\"} 0",
                "nodejs_eventloop_lag_max_seconds{worker=\"1\"} 0.002",
                "nodejs_eventloop_lag_max_seconds{worker=\"137\"} 0.002",
                "nodejs_eventloop_lag_stddev_seconds{worker=\"1\"} 0.001",
                "nodejs_eventloop_lag_stddev_seconds{worker=\"137\"} 0.001",
                "nodejs_eventloop_lag_p50_seconds{worker=\"1\"} 0.001",
                "nodejs_eventloop_lag_p50_seconds{worker=\"137\"} 0.001",
                "nodejs_eventloop_lag_p90_seconds{worker=\"1\"} 0.002",
                "nodejs_eventloop_lag_p90_seconds{worker=\"137\"} 0.002",
                "nodejs_eventloop_lag_p99_seconds{worker=\"1\"} 0.002",
                "nodejs_eventloop_lag_p99_seconds{worker=\"137\"} 0.002",
                "nodejs_heap_space_size_total_bytes{worker=\"1\",space=\"new\"} 100",
                "nodejs_heap_space_size_total_bytes{worker=\"137\",space=\"new\"} 100",
                "nodejs_heap_space_size_used_bytes{worker=\"1\",space=\"new\"} 40",
                "nodejs_heap_space_size_used_bytes{worker=\"137\",space=\"new\"} 40",
                "nodejs_heap_space_size_available_bytes{worker=\"1\",space=\"new\"} 60",
                "nodejs_heap_space_size_available_bytes{worker=\"137\",space=\"new\"} 60",
                "nodejs_active_resources{worker=\"1\",type=\"TCPSocketWrap\"} 2",
                "nodejs_active_resources{worker=\"137\",type=\"TCPSocketWrap\"} 2",
                "nodejs_active_resources_total{worker=\"1\"} 2",
                "nodejs_active_resources_total{worker=\"137\"} 2",
                "nodejs_gc_duration_seconds_sum{worker=\"137\",kind=\"minor\"} 0.03",
                "nodejs_gc_duration_seconds_count{worker=\"137\",kind=\"minor\"} 3",
                "nodejs_version_info{worker=\"1\",version=\"v24.1.2\",major=\"24\",minor=\"1\",patch=\"2\"} 1",
                "nodejs_version_info{worker=\"137\",version=\"v24.1.2\",major=\"24\",minor=\"1\",patch=\"2\"} 1",
            ]
            .map(String::from)
            .to_vec(),
        )
    );
}

/// A scrape whose last line has no line feed is a parse error to a strict
/// consumer, which drops the whole body rather than its last sample.
#[test]
fn ends_the_runtime_body_with_a_line_feed() {
    assert!(render_runtime(&[(None, &runtime_sample(150., vec![]))]).ends_with('\n'));
}
